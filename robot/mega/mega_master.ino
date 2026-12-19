/*
 * AMR — MEGA MASTER
 * Drive, odometry, trays, relays, sanitizer station, beacon, serial link.
 * FS-SR8 i-BUS -> Pin 17 (RX2). Relays ACTIVE-LOW.
 *
 * RELAY MAP
 *   A10  BAY_UV      UV lamps inside BOTH bays   — dashboard only
 *   A11  DRIVE_ISO   drive isolation             — must stay ON, re-asserted
 *   A12  MED_LIGHT   medicine bay white light    — follows the medicine tray
 *   A13  FOOD_LIGHT  food bay white light        — follows the food tray
 *   A15  FLOOR_UV    floor disinfection light    — CH10 or dashboard
 *   A14  free        was the sanitizer relay, see below
 *
 * L298N — TWO CHANNELS
 *   32 / 30  IN1 / IN2   beacon light, blinks once a second
 *   31 / 33  IN3 / IN4   sanitizer pump
 *   Both ENA and ENB are jumpered high, so the IN pins alone drive them.
 *
 *   THE PUMP MOVED OFF THE RELAY BOARD ON PURPOSE. On A14 its inrush was
 *   browning out the relay board and dropping A11, the drive isolation relay,
 *   which must stay on. Nothing in this code ever turned A11 off — it was the
 *   supply sagging. The L298N has its own motor supply and is built for this
 *   kind of load, so moving the pump there fixes the cause rather than the
 *   symptom. It also stops the relay clicking every time someone sanitises.
 *
 *   SUPPLY NOTE: the L298N drops roughly 2V, so its motor terminal is fed 7V
 *   to give the 5V pump the voltage it wants. Do not feed it 12V — the pump
 *   would see about 10V.
 *
 * SANITIZER STATION
 *   34  IR sensor      hand present
 *   35  yellow LED     lit whenever the station is armed
 *   37  green LED      lit while a hand is detected
 *   36  buzzer         two short rising notes on detection; a lower repeating
 *                      note once a second for four minutes while the emergency
 *                      stop is latched. Plain HIGH/LOW, no tone(): tone() takes
 *                      Timer2 on the Mega, which also drives PWM on pins 9 and
 *                      10 — M4's LPWM and M1's RPWM — so every beep would have
 *                      frozen two motor channels mid-drive. The pattern engine
 *                      is non-blocking; delay() here would stall the loop.
 *
 *   THE PUMP IS PROTECTED THREE WAYS, because it stuck on during testing and
 *   a pump that will not stop empties the reservoir onto the floor:
 *     1. a deadline computed when it starts, checked every loop
 *     2. an absolute cap, so even a corrupted deadline stops it
 *     3. the driver pins are driven OFF explicitly whenever it should not run
 *   None of these depend on the IR sensor still working.
 *
 *   THE IR IS DEBOUNCED. A bare digitalRead on a sensor mounted near switching
 *   relays flickers, which produced spurious triggers and made the station
 *   feel unreliable. A reading must hold steady for IR_STABLE_MS before it is
 *   believed, and a lockout after each dose stops noise restarting the pump.
 *
 * INA219 REMOVED — could not carry the robot's current, so there is no BAT
 *   field in the SENSORS line.
 *
 * NOTE: sscanf("%f") does NOT work on this Mega (no float scanf in this
 *       avr-libc build). Command parsing uses atof() — do not revert.
 *
 * Calibrated: CAL_FWD=1.044, CAL_ROT=3.19.
 *
 * MIXING FIX (bench verified): strafe and rotation columns were originally
 *   transposed — the vx term spun the robot and the w term slid it. M3/M4
 *   equations swapped so strafe is (+,-,-,+) and rotation is (+,-,+,-).
 *
 * ROS SIGN FIX (bench verified, six-direction test): forward and back were
 *   already right; strafe and rotation were both inverted. ROS defines +y as
 *   LEFT and +w as ANTICLOCKWISE, so the CMD inputs and the odometry dyb and
 *   dth terms are both negated. THESE PAIRS MUST MOVE TOGETHER — negating one
 *   without the other makes Nav2 steer the wrong way and shears the map.
 *
 * RC WATCHDOG: IBusBM caches the last frame it received, so readChannel()
 *   keeps returning valid numbers long after the transmitter is switched off.
 *   Watching channel values therefore never detected loss and the robot froze
 *   in manual mode holding stale stick positions. cnt_rec is the only thing
 *   that actually stops. A 500ms timeout flapped on late frames and caused a
 *   pulsating stop/start, so it is 1200ms.
 *
 * UPDATE: motor outputs now RAMP (RAMP_PER_S) instead of jumping, which
 *   smooths motion and softens current surges; emergency stops stay instant.
 *   STATE reports mode:AUTO|MANUAL, and BOOT is printed at start-up so the
 *   bridge can count unexpected restarts, which point to supply dips.
 */

#include <IBusBM.h>
#include <Wire.h>
#include <Adafruit_MLX90614.h>
#include <DHT.h>

IBusBM ibus;

// ---------- i-BUS channels (0-based, NOT pin numbers) ----------
const uint8_t CH_STRAFE=0, CH_FWD=1, CH_ROT=3, CH_MED=4, CH_FOOD=5,
              CH_MODE=7, CH_SPEED=8, CH_DISINF=9;

// ---------- RC link watchdog ----------
uint16_t lastFrameCount = 0;
unsigned long lastFrameMs = 0;
bool rcEverSeen = false, rcAlive = false;
const unsigned long RC_TIMEOUT = 1200;

// ---------- motor drivers (0=M1..3=M4) ----------
const uint8_t M_RPWM[4] = {10, 4, 6, 8};
const uint8_t M_LPWM[4] = {11, 5, 7, 9};
const uint8_t M_REN [4] = {22, 24, 26, 28};
const uint8_t M_LEN [4] = {23, 25, 27, 29};
bool M_INV[4] = {false,false,false,false};
int INV_STRAFE = 1, INV_ROT = 1;

// ---------- encoders ----------
const uint8_t M1_ENCA=18, M1_ENCB=19;
const uint8_t M2_ENCA=12, M2_ENCB=13;
const uint8_t M3_ENCA=2,  M3_ENCB=39;
const uint8_t M4_ENCA=3,  M4_ENCB=41;
volatile long c1=0, c2=0, c3=0, c4=0;

// ---------- tray actuators ----------
const uint8_t MED_RPWM=44, MED_LPWM=45, MED_EN=46;
const uint8_t FOOD_RPWM=47, FOOD_LPWM=48, FOOD_EN=49;

// ---------- relays (ACTIVE-LOW) ----------
#define RELAY_ON  LOW
#define RELAY_OFF HIGH
#define BAY_UV     A10
#define DRIVE_ISO  A11
#define MED_LIGHT  A12
#define FOOD_LIGHT A13
#define FLOOR_UV   A15
// A14 is free: the pump moved to the L298N

// ---------- L298N ----------
const uint8_t BEACON_IN1 = 32;   // channel A, beacon
const uint8_t BEACON_IN2 = 30;
const uint8_t PUMP_IN3   = 31;   // channel B, sanitizer pump
const uint8_t PUMP_IN4   = 33;

const unsigned long BEACON_MS = 1000;
bool beaconState = false;
unsigned long beaconNext = 0;

// ---------- sanitizer station ----------
const uint8_t IR_PIN     = 34;
const uint8_t LED_YELLOW = 35;
const uint8_t LED_GREEN  = 37;
const uint8_t BUZZER     = 36;

// Most IR obstacle modules pull their output LOW when something is in range.
// If yours is the opposite, flip this one line.
const bool IR_ACTIVE_LOW = true;

const unsigned long PUMP_RUN_MS     = 4000;      // one dose — four seconds
const unsigned long PUMP_HARD_MAX   = 5000;      // absolute cap, never exceeded
const unsigned long PUMP_LOCKOUT_MS = 2000;      // ignore the sensor after a dose
const unsigned long IR_STABLE_MS    = 60;        // a reading must hold this long
const unsigned long ESTOP_TOTAL_MS  = 240000UL;  // four minutes

// The buzzer is driven with plain HIGH/LOW — no tone(), no timers. tone() on
// the Mega commandeers Timer2, which also generates PWM on pins 9 and 10:
// M4's LPWM and M1's RPWM. Every beep would have frozen two motor channels
// and made the robot lurch when someone sanitised. Not worth a prettier note.

// Non-blocking beep pattern: a short queue of on/off steps. Blocking with
// delay() here would stall the drive loop, and a robot that pauses whenever
// someone sanitises is not acceptable.
const uint8_t BEEP_QUEUE = 8;
bool     beepLevel[BEEP_QUEUE];      // true = sounding
unsigned int beepDur[BEEP_QUEUE];    // milliseconds
uint8_t  beepHead = 0, beepTail = 0;
unsigned long beepStepUntil = 0;
bool beepBusy = false;

bool pumpRunning = false;
unsigned long pumpStart = 0, pumpUntil = 0, pumpLockUntil = 0;

// IR debounce state
bool irRaw = false, irStable = false, irPrev = false;
unsigned long irChangedAt = 0;

bool estopLatched = false;
unsigned long estopStart = 0, estopNextBeep = 0;

// queue one step: on or off, for a number of milliseconds
void beepPush(bool on, unsigned int ms){
  uint8_t next = (uint8_t)((beepTail + 1) % BEEP_QUEUE);
  if (next == beepHead) return;            // full: drop rather than block
  beepLevel[beepTail] = on;
  beepDur[beepTail]   = ms;
  beepTail = next;
}

void beepClear(){
  beepHead = beepTail = 0;
  beepBusy = false;
  digitalWrite(BUZZER, LOW);
}

// Two short beeps: unmistakable as an acknowledgement, and brief enough not
// to be irritating on every hand wash.
void beepAck(){
  beepPush(true,  90);
  beepPush(false, 80);
  beepPush(true,  90);
}

void serviceBuzzer(){
  unsigned long now = millis();
  if (beepBusy && (long)(now - beepStepUntil) < 0) return;   // step still running

  if (beepHead == beepTail){                                 // nothing queued
    if (beepBusy){ digitalWrite(BUZZER, LOW); beepBusy = false; }
    return;
  }

  bool on = beepLevel[beepHead];
  unsigned int d = beepDur[beepHead];
  beepHead = (uint8_t)((beepHead + 1) % BEEP_QUEUE);

  digitalWrite(BUZZER, on ? HIGH : LOW);
  beepBusy = true;
  beepStepUntil = now + d;
}

// ---------- sensors ----------
#define DHT_FOOD_PIN 42
#define DHT_MED_PIN  43
#define DHTTYPE DHT11
Adafruit_MLX90614 mlx = Adafruit_MLX90614();
DHT dhtFood(DHT_FOOD_PIN, DHTTYPE);
DHT dhtMed (DHT_MED_PIN,  DHTTYPE);
bool mlxOK=false;
float g_body=NAN, g_ft=NAN, g_fh=NAN, g_mt=NAN, g_mh=NAN;
unsigned long lastFast=0, lastSlow=0, lastState=0;

// ---------- odometry ----------
const float WHEEL_D    = 0.127;
const float COUNTS_REV = 1136.0;
const float CAL_FWD    = 1.044;
const float CAL_ROT    = 3.19;
const float M_PER_COUNT = (PI * WHEEL_D) / COUNTS_REV * CAL_FWD;
const float LX = 0.690 / 2.0;
const float LY = 0.590 / 2.0;
const float LSUM = LX + LY;

float odom_x=0, odom_y=0, odom_th=0;
float vx_r=0, vy_r=0, w_r=0;
long p1=0, p2=0, p3=0, p4=0;
unsigned long lastOdom=0;

// ---------- autonomous command ----------
float cmd_vx=0, cmd_vy=0, cmd_w=0;
unsigned long lastCmd=0;
const unsigned long CMD_TIMEOUT = 500;

const float VMAX = 0.9;
const float WMAX = 3.0;

// ---------- payload state ----------
bool st_medTray  = false;
bool st_foodTray = false;
bool st_floorUv  = false;
bool st_san      = false;      // pump forced on from the dashboard
bool st_uv       = false;
bool st_empty    = false;

// A dashboard-forced run also gets a deadline. A switch left on by accident
// should not run the pump until the reservoir is dry.
unsigned long sanForceUntil = 0;
const unsigned long SAN_FORCE_MAX_MS = 10000;

int lastMedSw = -1, lastFoodSw = -1, lastDisSw = -1;

// ---------- tuning ----------
const int   DEADBAND = 40;
const float ROT_GAIN = 0.7;
const bool  MODE_HIGH_IS_AUTO = true;

// ---------- motor ramp (smooth acceleration) ----------
// Outputs move towards their targets at a limited rate instead of jumping.
// This removes the jerk of instant full-power changes, reduces current surges
// that can dip the supply, and makes direction changes pass gently through 0.
const float RAMP_PER_S = 1200.0;    // PWM units per second: 0 to full in about 0.2 s
long  motTarget[4]  = {0, 0, 0, 0};
float motOut[4]     = {0, 0, 0, 0};
int   motWritten[4] = {0, 0, 0, 0};
unsigned long lastRampUs = 0;
bool  g_auto = false;               // current drive mode, reported in STATE
bool  lastAutoSent = false;

// ---------- encoder ISRs ----------
void isr1(){ digitalRead(M1_ENCB) ? c1-- : c1++; }
void isr3(){ digitalRead(M3_ENCB) ? c3++ : c3--; }
void isr4(){ digitalRead(M4_ENCB) ? c4-- : c4++; }
ISR(PCINT0_vect){ if (PINB & (1<<PB6)) { (PINB & (1<<PB7)) ? c2-- : c2++; } }

int readCh(uint8_t ch){ return ibus.readChannel(ch) & 0x0FFF; }
bool chValid(int raw){ return (raw > 900 && raw < 2100); }

int stickToCmd(int raw){
  if (!chValid(raw)) return 0;
  int v = raw - 1500;
  if (v > -DEADBAND && v < DEADBAND) return 0;
  if (v > 500) v = 500;
  if (v < -500) v = -500;
  return (int)((long)v * 255 / 500);
}
void writeMotor(uint8_t i, int val){
  if (val>=0){ analogWrite(M_RPWM[i],val); analogWrite(M_LPWM[i],0); }
  else       { analogWrite(M_RPWM[i],0);   analogWrite(M_LPWM[i],-val); }
}
// Sets the TARGET for one motor; rampMotors() moves the real output towards it.
void driveMotor(uint8_t i, long val){
  if (M_INV[i]) val = -val;
  if (val>255) val=255;
  if (val<-255) val=-255;
  motTarget[i] = val;
}
void stopAllMotors(){ for(uint8_t i=0;i<4;i++) driveMotor(i,0); }      // ramped stop
void stopAllMotorsNow(){                                                // instant stop
  for(uint8_t i=0;i<4;i++){ motTarget[i]=0; motOut[i]=0; motWritten[i]=0; writeMotor(i,0); }
}
void rampMotors(){
  unsigned long now = micros();
  float dt = (now - lastRampUs) / 1000000.0;
  lastRampUs = now;
  if (dt > 0.1) dt = 0.1;
  float step = RAMP_PER_S * dt;
  for (uint8_t i=0;i<4;i++){
    float d = motTarget[i] - motOut[i];
    if (d > step) d = step; else if (d < -step) d = -step;
    motOut[i] += d;
    int v = (int)lround(motOut[i]);
    if (v != motWritten[i]){ motWritten[i] = v; writeMotor(i, v); }
  }
}
void driveActuator(uint8_t rpwm,uint8_t lpwm,int dir){
  if (dir>0){ digitalWrite(rpwm,HIGH); digitalWrite(lpwm,LOW); }
  else      { digitalWrite(rpwm,LOW);  digitalWrite(lpwm,HIGH); }
}
/* ---------- skin temperature to an estimated core temperature ----------
 * The MLX90614 measures SKIN, not core, and skin sits several degrees below
 * core — which is why a healthy person reads about 32 C raw rather than 36.5.
 * Non-contact thermometers close that gap by compensating for how much heat
 * the skin is losing to the room: the colder the room, the wider the gap.
 *
 * BE HONEST ABOUT WHAT THIS IS. It is an approximation, not a clinical
 * calibration, and it must not be presented as a medical-grade reading. To
 * calibrate it, measure someone with a real thermometer, read the RAW value
 * this prints, and adjust MLX_OFFSET until they agree — then say in the report
 * that it was calibrated against a reference instrument at a fixed distance.
 *
 * DISTANCE MATTERS MORE THAN THE MATHS. The sensor averages everything in its
 * field of view, so at 30 cm most of that view is room, not forehead. Read at
 * 2-5 cm. If the number still looks low, move closer before changing numbers
 * here.
 */
const bool  MLX_COMPENSATE = true;
const float MLX_GAIN   = 0.25;   // share of the skin-to-room gap added back
const float MLX_OFFSET = 2.4;    // fixed correction — calibrate this one

float skinToCore(float skin, float ambient){
  if (isnan(skin)) return NAN;
  if (!MLX_COMPENSATE) return skin;
  if (isnan(ambient)) return skin + MLX_OFFSET;
  return skin + MLX_GAIN * (skin - ambient) + MLX_OFFSET;
}

void printField(float v, int dp){
  if (isnan(v)) Serial.print(F("--"));
  else Serial.print(v, dp);
}

// ---------- mixing: driveMix(strafe, forward, rot) ----------
void driveMix(long vx, long vy, long w){
  long m1 = vy + vx + w;
  long m2 = vy - vx - w;
  long m3 = vy - vx + w;
  long m4 = vy + vx - w;
  long m = labs(m1);
  if(labs(m2)>m)m=labs(m2);
  if(labs(m3)>m)m=labs(m3);
  if(labs(m4)>m)m=labs(m4);
  if(m>255){ m1=m1*255/m; m2=m2*255/m; m3=m3*255/m; m4=m4*255/m; }
  driveMotor(0,m1); driveMotor(1,m2); driveMotor(2,m3); driveMotor(3,m4);
}

// ---------- is the pump allowed to run right now? ----------
// One place decides, and it answers from the clock alone — never from the
// sensor. So a stuck IR reading cannot hold the pump on.
bool pumpShouldRun(){
  unsigned long now = millis();

  if (pumpRunning){
    if ((long)(now - pumpUntil) >= 0) return false;      // deadline passed
    if (now - pumpStart >= PUMP_HARD_MAX) return false;  // absolute cap
    return true;
  }
  if (st_san){
    if ((long)(now - sanForceUntil) >= 0) return false;  // forced run expired
    return true;
  }
  return false;
}

void setPump(bool on){
  // Driven explicitly both ways, every time — never left to a stale decision.
  digitalWrite(PUMP_IN3, on ? HIGH : LOW);
  digitalWrite(PUMP_IN4, LOW);
}

// ---------- payload to hardware ----------
void applyPayload(){
  // A11 is re-asserted here, every loop. It was seen dropping when the pump
  // fired from the relay board. The pump has moved to the L298N, which should
  // cure it — this stays as a cheap belt and braces.
  digitalWrite(DRIVE_ISO, RELAY_ON);

  driveActuator(MED_RPWM,  MED_LPWM,  st_medTray  ? +1 : -1);
  driveActuator(FOOD_RPWM, FOOD_LPWM, st_foodTray ? +1 : -1);

  // bay lights follow their tray so the patient can see inside
  digitalWrite(MED_LIGHT,  st_medTray  ? RELAY_ON : RELAY_OFF);
  digitalWrite(FOOD_LIGHT, st_foodTray ? RELAY_ON : RELAY_OFF);

  digitalWrite(BAY_UV,   st_uv      ? RELAY_ON : RELAY_OFF);
  digitalWrite(FLOOR_UV, st_floorUv ? RELAY_ON : RELAY_OFF);

  setPump(pumpShouldRun());
}

// ---------- sanitizer station ----------
void serviceSanitizer(){
  unsigned long now = millis();

  // --- debounce the IR: believe a reading only once it has held steady ---
  bool raw = digitalRead(IR_PIN);
  bool hand = IR_ACTIVE_LOW ? (raw == LOW) : (raw == HIGH);

  if (hand != irRaw){
    irRaw = hand;
    irChangedAt = now;                 // start the clock on the new value
  } else if (now - irChangedAt >= IR_STABLE_MS){
    irStable = irRaw;                  // held long enough, accept it
  }

  digitalWrite(LED_GREEN, irStable ? HIGH : LOW);

  // --- stop first, always, before anything can start it again ---
  if (pumpRunning && !pumpShouldRun()){
    pumpRunning = false;
    pumpLockUntil = now + PUMP_LOCKOUT_MS;
    setPump(false);
    Serial.println(F("SAN done"));
  }
  if (st_san && (long)(now - sanForceUntil) >= 0){
    st_san = false;                    // a forced run expires on its own
    setPump(false);
    Serial.println(F("SAN force expired"));
  }

  // --- rising edge only, and not during the lockout ---
  bool rising = (irStable && !irPrev);
  irPrev = irStable;

  if (rising && !pumpRunning && (long)(now - pumpLockUntil) >= 0){
    pumpRunning = true;
    pumpStart = now;
    pumpUntil = now + PUMP_RUN_MS;
    beepAck();                       // acknowledge immediately, before the pump
    Serial.println(F("SAN dispensing"));
  }

  // --- emergency stop alarm ---
  // Four minutes, not indefinitely: an alarm nobody can silence gets ignored,
  // and in a ward it would be genuinely disruptive.
  if (estopLatched){
    if (now - estopStart >= ESTOP_TOTAL_MS){
      estopLatched = false;
      Serial.println(F("ESTOP alarm ended"));
    } else if (now >= estopNextBeep){
      estopNextBeep = now + 1000;      // once a second while latched
      beepPush(true, 250); beepPush(false, 50);
    }
  }

  digitalWrite(LED_YELLOW, HIGH);      // armed indicator, re-asserted
}

// ---------- beacon ----------
void serviceBeacon(){
  unsigned long now = millis();
  if (now < beaconNext) return;
  beaconNext = now + BEACON_MS;
  beaconState = !beaconState;
  digitalWrite(BEACON_IN1, beaconState ? HIGH : LOW);
  digitalWrite(BEACON_IN2, LOW);
}

// ---------- serial (atof parsing — NOT sscanf) ----------
bool tokenIs(const char* s, const char* t){
  while (*t){ if (*s != *t) return false; s++; t++; }
  return (*s == ' ' || *s == 0);
}

void sendState(){
  Serial.print(F("STATE medtray:")); Serial.print(st_medTray  ? 1 : 0);
  Serial.print(F(" foodtray:"));     Serial.print(st_foodTray ? 1 : 0);
  Serial.print(F(" floor:"));        Serial.print(st_floorUv  ? 1 : 0);
  Serial.print(F(" san:"));          Serial.print(pumpShouldRun() ? 1 : 0);
  Serial.print(F(" uv:"));           Serial.print(st_uv       ? 1 : 0);
  Serial.print(F(" empty:"));        Serial.print(st_empty    ? 1 : 0);
  Serial.print(F(" mode:"));         Serial.print(g_auto ? F("AUTO") : F("MANUAL"));
  Serial.print(F(" estop:"));        Serial.println(estopLatched ? 1 : 0);
}

void handleLine(char* b){
  if (b[0]=='R' && (b[1]==0 || b[1]==' ')){
    noInterrupts(); c1=c2=c3=c4=0; interrupts();
    p1=p2=p3=p4=0; odom_x=odom_y=odom_th=0;
    Serial.println(F("ODOM RESET"));
    return;
  }

  if (b[0]=='C' && b[1]=='M' && b[2]=='D'){
    char* p = b + 4;
    float a = atof(p);
    while (*p && *p != ' ') p++;
    while (*p == ' ') p++;
    float bb = atof(p);
    while (*p && *p != ' ') p++;
    while (*p == ' ') p++;
    float c = atof(p);
    cmd_vx=a; cmd_vy=bb; cmd_w=c; lastCmd=millis();
    return;
  }

  if (tokenIs(b, "TRAY")){
    char* p = b + 5;
    bool open = (strstr(p, "OPEN") != NULL);
    if (tokenIs(p, "MED"))       st_medTray  = open;
    else if (tokenIs(p, "FOOD")) st_foodTray = open;
    applyPayload(); sendState();
    return;
  }

  if (tokenIs(b, "RELAY")){
    char* p = b + 6;
    bool on = (strstr(p, "ON") != NULL) && (strstr(p, "OFF") == NULL);
    if (tokenIs(p, "FLOOR"))    st_floorUv = on;
    else if (tokenIs(p, "DIS")) st_floorUv = on;   // older name for the same lamp
    else if (tokenIs(p, "SAN")){
      st_san = on;
      sanForceUntil = on ? (millis() + SAN_FORCE_MAX_MS) : 0;
    }
    else if (tokenIs(p, "UV"))  st_uv = on;
    applyPayload(); sendState();
    return;
  }

  if (tokenIs(b, "BAY")){
    st_empty = (strstr(b, "1") != NULL);
    applyPayload(); sendState();
    return;
  }

  if (tokenIs(b, "ESTOP")){
    bool on = (strstr(b, "0") == NULL);
    if (on && !estopLatched){
      estopLatched = true;
      estopStart = millis();
      estopNextBeep = millis();
      beepPush(true, 400); beepPush(false, 50);   // immediate, not on the next tick
      stopAllMotorsNow();
      Serial.println(F("ESTOP latched"));
    } else if (!on){
      estopLatched = false;
      Serial.println(F("ESTOP cleared"));
    }
    sendState();
    return;
  }
}

void readSerialCmd(){
  static char buf[64];
  static uint8_t n=0;
  while (Serial.available()){
    char ch = Serial.read();
    if (ch=='\n' || ch=='\r'){
      if (n>0){ buf[n]=0; n=0; handleLine(buf); }
      else n=0;
    } else if (n < sizeof(buf)-1){
      buf[n++]=ch;
    }
  }
}

// ---------- odometry ----------
void updateOdom(){
  unsigned long nowMs = millis();
  if (nowMs - lastOdom < 100) return;
  float dt = (nowMs - lastOdom) / 1000.0;
  lastOdom = nowMs;

  long s1,s2,s3,s4;
  noInterrupts(); s1=c1; s2=c2; s3=c3; s4=c4; interrupts();

  float d1 = (s1 - p1) * M_PER_COUNT;
  float d2 = (s2 - p2) * M_PER_COUNT;
  float d3 = (s3 - p3) * M_PER_COUNT;
  float d4 = (s4 - p4) * M_PER_COUNT;
  p1=s1; p2=s2; p3=s3; p4=s4;

  float dxb =  ( d1 + d2 + d3 + d4) / 4.0;
  float dyb = -( d1 - d2 - d3 + d4) / 4.0;                    // ROS FIX: +y = LEFT
  float dth = -( d1 - d2 + d3 - d4) / (4.0*LSUM) * CAL_ROT;   // ROS FIX: +w = ANTICLOCKWISE

  vx_r = dxb / dt;  vy_r = dyb / dt;  w_r = dth / dt;

  float cth = cos(odom_th), sth = sin(odom_th);
  odom_x  += dxb * cth - dyb * sth;
  odom_y  += dxb * sth + dyb * cth;
  odom_th += dth;

  Serial.print(F("ODOM "));
  Serial.print(odom_x,3); Serial.print(' ');
  Serial.print(odom_y,3); Serial.print(' ');
  Serial.print(odom_th,3); Serial.print(' ');
  Serial.print(vx_r,3); Serial.print(' ');
  Serial.print(vy_r,3); Serial.print(' ');
  Serial.println(w_r,3);
}

void serviceSensors(bool moving){
  unsigned long nowMs = millis();
  if (nowMs - lastFast >= 500){
    lastFast = nowMs;
    if (mlxOK){
      float skin = mlx.readObjectTempC();
      float amb  = mlx.readAmbientTempC();
      g_body = skinToCore(skin, amb);
    }
  }
  if (!moving && (nowMs - lastSlow >= 2000)){
    lastSlow = nowMs;
    g_ft=dhtFood.readTemperature(); g_fh=dhtFood.readHumidity();
    g_mt=dhtMed.readTemperature();  g_mh=dhtMed.readHumidity();
    // no BAT field: the INA219 could not carry the robot's current
    Serial.print(F("SENSORS body:")); printField(g_body,1);
    if (mlxOK){                       // raw skin and room, for calibration
      Serial.print(F(" skin:")); Serial.print(mlx.readObjectTempC(),1);
      Serial.print(F(" amb:"));  Serial.print(mlx.readAmbientTempC(),1);
    }
    Serial.print(F(" food:")); printField(g_ft,0); Serial.print('/'); printField(g_fh,0);
    Serial.print(F(" med:"));  printField(g_mt,0); Serial.print('/'); printField(g_mh,0);
    Serial.print(F(" rc:"));   Serial.print(rcAlive ? F("OK") : F("LOST"));
    Serial.println();
  }
  if (nowMs - lastState >= 3000){ lastState = nowMs; sendState(); }
}

void setup(){
  // FIRST, before anything else: hold the pump off.
  // On reset the Mega's pins revert to high-impedance inputs, and a floating
  // L298N input can read HIGH and run the motor. On a relay that did not
  // matter because the coil needed current; on a driver it means the pump
  // runs during every reset and boot, which is what was seen.
  // 10k pulldowns on IN3 and IN4 are the proper fix, because they hold the
  // driver off even while the Mega is unpowered — this only covers the time
  // from setup() onward.
  pinMode(PUMP_IN3, OUTPUT); pinMode(PUMP_IN4, OUTPUT);
  digitalWrite(PUMP_IN3, LOW); digitalWrite(PUMP_IN4, LOW);

  Serial.begin(115200);
  Serial.println(F("BOOT"));          // the bridge counts unexpected restarts
  ibus.begin(Serial2);

  for(uint8_t i=0;i<4;i++){
    pinMode(M_RPWM[i],OUTPUT); pinMode(M_LPWM[i],OUTPUT);
    pinMode(M_REN[i],OUTPUT);  pinMode(M_LEN[i],OUTPUT);
    digitalWrite(M_REN[i],HIGH); digitalWrite(M_LEN[i],HIGH);
  }

  pinMode(M1_ENCA,INPUT); pinMode(M1_ENCB,INPUT);
  pinMode(M2_ENCA,INPUT); pinMode(M2_ENCB,INPUT);
  pinMode(M3_ENCA,INPUT); pinMode(M3_ENCB,INPUT);
  pinMode(M4_ENCA,INPUT); pinMode(M4_ENCB,INPUT);
  attachInterrupt(digitalPinToInterrupt(M1_ENCA), isr1, RISING);
  attachInterrupt(digitalPinToInterrupt(M3_ENCA), isr3, RISING);
  attachInterrupt(digitalPinToInterrupt(M4_ENCA), isr4, RISING);
  PCICR |= (1<<PCIE0); PCMSK0 |= (1<<PCINT6);

  pinMode(MED_RPWM,OUTPUT);pinMode(MED_LPWM,OUTPUT);pinMode(MED_EN,OUTPUT);
  pinMode(FOOD_RPWM,OUTPUT);pinMode(FOOD_LPWM,OUTPUT);pinMode(FOOD_EN,OUTPUT);
  digitalWrite(MED_EN,HIGH); digitalWrite(FOOD_EN,HIGH);

  setPump(false);                       // already held low at the top of setup
  pinMode(BEACON_IN1, OUTPUT); pinMode(BEACON_IN2, OUTPUT);
  digitalWrite(BEACON_IN1, LOW); digitalWrite(BEACON_IN2, LOW);

  pinMode(BAY_UV,OUTPUT);    pinMode(DRIVE_ISO,OUTPUT);
  pinMode(MED_LIGHT,OUTPUT); pinMode(FOOD_LIGHT,OUTPUT);
  pinMode(FLOOR_UV,OUTPUT);
  digitalWrite(DRIVE_ISO,RELAY_ON);
  digitalWrite(BAY_UV,RELAY_OFF);    digitalWrite(FLOOR_UV,RELAY_OFF);
  digitalWrite(MED_LIGHT,RELAY_OFF); digitalWrite(FOOD_LIGHT,RELAY_OFF);

  // INPUT_PULLUP steadies a floating or weakly driven IR output, which is a
  // common cause of the flicker this station showed
  pinMode(IR_PIN, IR_ACTIVE_LOW ? INPUT_PULLUP : INPUT);
  pinMode(LED_YELLOW, OUTPUT); pinMode(LED_GREEN, OUTPUT);
  pinMode(BUZZER, OUTPUT);
  beepClear();
  digitalWrite(LED_YELLOW, HIGH);
  digitalWrite(LED_GREEN, LOW);
  digitalWrite(BUZZER, LOW);

  dhtFood.begin(); dhtMed.begin();

  // I2C: the MLX90614 is specified for 100 kHz. The bus was running at 400
  // kHz, which is fine on a short bench wire but fails on the robot's longer
  // run beside the motors — which is exactly why the sensor tested perfectly
  // on its own and would not start once installed.
  // The clock is also set BEFORE begin() now. The old order called begin()
  // at whatever speed Wire defaulted to and then changed it underneath.
  Wire.begin();
  Wire.setClock(100000);
  delay(50);                       // let the bus settle before probing
  mlxOK = mlx.begin();
  Serial.print(F("MLX90614: "));
  Serial.println(mlxOK ? F("ok") : F("NOT FOUND - check SDA 20, SCL 21, pull-ups"));

  // Settle the debounce so a floating pin at boot cannot fire the pump.
  // Seed irPrev from the ACTUAL sensor state rather than assuming no hand:
  // if something is already in front of the sensor at power-up, assuming
  // "no hand" would manufacture a rising edge and dispense unasked.
  bool bootRaw = digitalRead(IR_PIN);
  irRaw = irStable = irPrev = IR_ACTIVE_LOW ? (bootRaw == LOW) : (bootRaw == HIGH);
  irChangedAt = millis();

  // A one second lockout here was eating the very first hand detection, which
  // made the station feel dead on the first try. The debounce alone is enough
  // protection at boot.
  pumpLockUntil = millis();

  // short chirp so you can hear the board came up
  beepPush(true, 60);

  stopAllMotorsNow();
  applyPayload();
}

void loop(){
  readSerialCmd();

  // ----- RC link watchdog -----
  // cnt_rec is the ONLY thing that stops when the transmitter does; the cached
  // channel values keep reading valid forever. See the header note.
  uint16_t fc = ibus.cnt_rec;
  if (fc != lastFrameCount){
    lastFrameCount = fc;
    lastFrameMs = millis();
    rcEverSeen = true;
  }
  rcAlive = rcEverSeen && ((millis() - lastFrameMs) < RC_TIMEOUT);

  int modeRaw = readCh(CH_MODE);
  bool autonomous;
  if (!rcAlive) autonomous = true;                 // transmitter gone -> autonomous
  else autonomous = MODE_HIGH_IS_AUTO ? (modeRaw>1500) : (modeRaw<1500);
  g_auto = autonomous;
  if (g_auto != lastAutoSent){ lastAutoSent = g_auto; sendState(); }

  bool moving = false;

  if (estopLatched){
    stopAllMotorsNow();
  } else if (!autonomous){
    // ----- MANUAL: sticks (verified correct — no ROS sign flips here) -----
    long vx = (long)stickToCmd(readCh(CH_STRAFE)) * INV_STRAFE;
    long vy = (long)stickToCmd(readCh(CH_FWD));
    long w  = (long)(stickToCmd(readCh(CH_ROT)) * ROT_GAIN) * INV_ROT;
    moving = (vx!=0 || vy!=0 || w!=0);

    int  spdRaw = readCh(CH_SPEED);
    long scale  = chValid(spdRaw) ? (spdRaw - 1000) : 1000;
    if(scale<0)scale=0;
    if(scale>1000)scale=1000;

    driveMix(vx*scale/1000, vy*scale/1000, w*scale/1000);
  } else {
    // ----- AUTONOMOUS: velocity command from UNO Q -----
    if ((millis() - lastCmd) < CMD_TIMEOUT){
      long vy_pwm = (long)( cmd_vx * 255.0 / VMAX);
      long vx_pwm = (long)(-cmd_vy * 255.0 / VMAX);   // ROS FIX: +y (left)
      long w_pwm  = (long)(-cmd_w  * 255.0 / WMAX);   // ROS FIX: +w (anticlockwise)
      if(vx_pwm>255)vx_pwm=255; if(vx_pwm<-255)vx_pwm=-255;
      if(vy_pwm>255)vy_pwm=255; if(vy_pwm<-255)vy_pwm=-255;
      if(w_pwm>255)w_pwm=255;   if(w_pwm<-255)w_pwm=-255;
      moving = (vx_pwm!=0 || vy_pwm!=0 || w_pwm!=0);
      driveMix(vx_pwm, vy_pwm, w_pwm);
    } else {
      stopAllMotors();
    }
  }

  rampMotors();                       // move motor outputs towards their targets

  // ----- transmitter switches and the dashboard are INDEPENDENT -----
  // A switch acts only when somebody physically MOVES it. The position it
  // happens to be resting in is never applied on its own.
  //
  // This matters because the receiver keeps emitting failsafe frames when the
  // transmitter is off, so the link still reads as alive and the switches
  // still read a position — usually "closed". The old code took the first
  // reading after a reconnect as a flick and slammed the tray shut a moment
  // after a nurse opened it from the dashboard, which made loading a tray
  // impossible. Now the first reading is recorded quietly and changes nothing;
  // only a real movement afterwards does anything.
  if (rcAlive){
    int medSw  = (readCh(CH_MED)    > 1500) ? 1 : 0;
    int foodSw = (readCh(CH_FOOD)   > 1500) ? 1 : 0;
    int disSw  = (readCh(CH_DISINF) > 1500) ? 1 : 0;

    bool changed = false;

    if (lastMedSw < 0)            lastMedSw  = medSw;      // learn, do not act
    else if (medSw != lastMedSw){ lastMedSw  = medSw;  st_medTray  = medSw;  changed = true; }

    if (lastFoodSw < 0)             lastFoodSw = foodSw;
    else if (foodSw != lastFoodSw){ lastFoodSw = foodSw; st_foodTray = foodSw; changed = true; }

    if (lastDisSw < 0)            lastDisSw  = disSw;
    else if (disSw != lastDisSw){ lastDisSw  = disSw;  st_floorUv  = disSw;  changed = true; }

    if (changed){ applyPayload(); sendState(); }
  } else {
    // Transmitter gone: forget the positions, so that whatever the switches
    // are resting in when it returns is learned rather than applied.
    lastMedSw = lastFoodSw = lastDisSw = -1;
  }

  serviceSanitizer();
  serviceBuzzer();         // non-blocking: never delay() the drive loop
  applyPayload();          // pump and A11 are re-evaluated every loop
  serviceBeacon();
  updateOdom();
  serviceSensors(moving);
}

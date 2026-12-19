# The real robot

Zovtra Ward Ops is not a mock-up. It runs a physical ward robot built and tested by our team at KNUST, Ghana (originally the ARM 2026 final-year project). The Jira app's **Demo** mode simulates this robot so judges can try everything without hardware; **Live** mode connects the real one.

![The ward robot](robot.jpg)

## Hardware
| Part | What it does |
|---|---|
| Arduino UNO Q (Qualcomm QRB2210, Debian, ROS 2 Jazzy in Docker) | Navigation, ROS 2, Ward Agent, Jira bridge |
| Arduino Mega 2560 | Motor control, trays, sensors, relays |
| 4 × GA32 71:1 geared motors, BTS7960 drivers, 127 mm mecanum wheels | Omnidirectional drive with wheel odometry |
| RPLIDAR C1 | Mapping and obstacle avoidance |
| 2 × 12 V linear actuators | Medicine tray and food tray |
| MLX90614 infrared sensor | Contactless body temperature screening |
| 2 × DHT11 | Medicine bay and food bay temperature and humidity |
| Camera on the operator dashboard | Video stays on the ward network, never sent to Jira |
| 3S7P 18650 pack (17.5 Ah) | Power |
| FlySky FS-ST8 transmitter | Manual override, always wins over autonomous mode |

## Software on the robot
- **ROS 2 Jazzy** with slam_toolbox (mapping and localisation) and **Nav2** (path planning, obstacle avoidance), started by a systemd service at power-on.
- **Mega bridge** (`mega_bridge`): odometry from the wheel encoders, drive commands to the Mega.
- **Ward Agent** ([`robot/ward_agent.py`](../robot/ward_agent.py)): turns a request into a plan with NVIDIA Nemotron, then **checks every step in code before anything moves**: known locations only, trays open only at a bed, one tray at a time, never drive with a tray open, wait at the bed until the item is collected (up to 6 minutes), 3-second warning before a tray closes.
- **Zovtra bridge** ([`robot/zovtra_bridge.py`](../robot/zovtra_bridge.py)): sends readings to the Forge web trigger every minute, collects deliveries, passes them to the Ward Agent, forwards **Collected** and **Stop**, and reports each step back to Jira.
- **Operator dashboard** on the robot's own network: live map, lidar, camera, trays.

```
Nurse (Jira page or Rovo chat)
        │
Forge app: Jira work items, alerts, Rovo agent, MCP tools
        │  HTTPS web trigger (secret token)
Zovtra bridge on the robot
        │  ROS 2 topics
Ward Agent (plan + safety checks) ── Nav2 ── Mega ── motors, trays, sensors
```

## Diagrams
How the ward robot connects to Jira and Rovo, and how one delivery runs:

![Zovtra Ward Ops architecture](diagrams/zovtra-architecture.png)
![One delivery, from request to closed Jira work item](diagrams/delivery-flow.png)

The robot's own design, from our ARM 2026 final-year paper:

| Diagram | What it shows |
|---|---|
| [System block diagram](diagrams/system-block-diagram.png) | UNO Q (ROS 2) and Mega 2560 split, sensors, dashboards, drive, payload |
| [Wiring schematic](diagrams/wiring-schematic.png) | Power distribution, motor and actuator drivers, sensors, relays |
| [Map construction](diagrams/map-construction-flowchart.png) | Mapping a new ward, then switching to localisation |
| [Navigation cycle](diagrams/navigation-cycle-flowchart.png) | Goal to arrival with Nav2, trajectory simulation and recovery |
| [Identification](diagrams/identification-flowchart.png) | On-camera face recognition and the nurse identity step before trays unlock |
| [FPV video link](diagrams/fpv-video-link.png) | Two-way telepresence link, independent of the computer |
| [Flowchart symbol key](diagrams/flowchart-symbol-key.png) | Symbols used in the flowcharts |

## Tested on the real robot (December 2026)
| Date | What happened | Jira |
|---|---|---|
| 11 Dec | Live readings from the robot appear in Jira: medicine bay 30 °C, 65 % humidity | Ward tab |
| 12 Dec | First delivery from Jira reached the robot. The Ward Agent's safety check **refused** the AI's plan because it would have driven with the medicine tray open. Jira recorded the reason. | WARD-13 (failed, as designed) |
| 12 Dec | Medicine delivered to Bed 2 from Jira, tray opened at the bed, closed after **Collected**, robot returned to base | WARD-14, WARD-15 (done) |
| 12 Dec | **Medicine and food in one trip** to Bed 2: medicine tray first, then food, each confirmed separately | WARD-18 (done) |
| 12 Dec | Food to Bed 1. The robot first refused to move: an object placed beside the lidar looked like an obstacle on top of the robot. Cleared, then delivered. | WARD-20 |

![Delivery in Jira](jira-delivery.png)
![Ward Robot agent in Rovo](rovo-chat.png)

## Photos and measurements
| | |
|---|---|
| ![Frame during fabrication](photos/fabrication-frame.jpg) | ![Completed robot](photos/completed-robot.jpg) |
| Frame during fabrication | Completed robot |
| ![Electronics bay as designed](photos/electronics-bay-design.png) | ![Electronics bay as built](photos/electronics-bay-built.jpg) |
| Electronics bay, designed | Electronics bay, as built |

3D design: [front](photos/3d-front.png), [back, internal layout](photos/3d-back-internal.png), [left, compartments out](photos/3d-left-compartments.png), [right, compartments out](photos/3d-right-compartments.png).

![Operator dashboard during a live session](photos/operator-dashboard-live.png)
*Operator dashboard during a live session: lidar map, saved beds, trays, camera.*

![Clinical dashboard after the nurse identity step](photos/clinical-dashboard-face-verified.png)
*Clinical dashboard: the staff member is recognised on the camera and confirmed, so the trays unlock.*

![One-hour trend record](photos/one-hour-trend-record.png)
*One-hour record from the robot: body temperature and both storage bays.*

Measured on the running robot:
- Lidar 10.16 Hz, wheel odometry 9.94 Hz, face detection 10.02 fps, face recognition 10.00 fps against 10 Hz targets ([chart](photos/measured-data-rates.png)).
- Face detection settles from 11.55 to about 10 fps within 30 s of start-up ([chart](photos/face-detection-rate.png)).
- Odometry correction factors: 1.044 for translation, 3.190 for rotation (mecanum roller slip) ([chart](photos/odometry-correction-factors.png)).

## Code on GitHub
| File | Runs on | What it does |
|---|---|---|
| [`robot/mega/mega_master.ino`](../robot/mega/mega_master.ino) | Arduino Mega 2560 | Mecanum mixing, encoders, trays, sensors, relays, RC failover |
| [`robot/ros/arm_bridge/mega_bridge.py`](../robot/ros/arm_bridge/mega_bridge.py) | UNO Q, ROS 2 | Serial link to the Mega: odometry out, drive commands in, saved beds |
| [`robot/ward_agent.py`](../robot/ward_agent.py) | UNO Q, ROS 2 | Ward Agent: AI plan plus safety checks in code |
| [`robot/zovtra_bridge.py`](../robot/zovtra_bridge.py) | UNO Q | Link between the robot and the Forge app |
| [`robot/dashboard/operator.html`](../robot/dashboard/operator.html) | UNO Q web server | Operator dashboard: map, navigation, video, vitals, trends |
| [`robot/dashboard/clinical.html`](../robot/dashboard/clinical.html) | UNO Q web server | Clinical dashboard: nurse verification, video, trays |
| [`robot/zovtra.env.example`](../robot/zovtra.env.example) | UNO Q | Settings template (the real token is never committed) |

The camera is an **Ameba AMB82 Mini**. It joins the UNO Q's own Wi-Fi access point and sends face detection and recognition results to the dashboards; its Wi-Fi password is kept off GitHub.

## Problems the real robot taught us (and the fixes)
- **Clock jump at power-on.** The UNO Q has no battery-backed clock, so it starts with the last saved time and jumps hours ahead once online. Starting ROS during that jump left localisation dead. The start script now waits for the clock to sync (and carries on after 90 s when there is no internet).
- **A delivery stuck after a shutdown blocked the queue.** The app now closes deliveries the bridge can no longer finish (when the bridge restarts, or after 20 minutes without news) and says so in Jira.
- **An empty room read 34 °C on the body sensor** in Ghana's heat. Patient detection now starts at 35 °C.
- **The tray closed on a timer**, even if the patient had not taken the item. The robot now waits for **Collected** from Jira or Rovo, warns, then closes; if nobody confirms in 6 minutes the delivery is marked *not collected* for a nurse to follow up.

## Automated checks
- `npm test`: 142 checks on the Forge app (alert rules, demo and live delivery life cycle, collection, two-tray trips, stop, offline, storage use).
- `npm run test:robot`: the bridge and the Ward Agent with a fake ROS 2 (plan validation, collected, timeout, cancel, two trays, wrong-tray confirmation ignored).

## Honest limits
- Body temperature is a non-contact **screening estimate**, not a clinical measurement.
- The "UV" lamps are LEDs standing in for UV-C; the robot does not claim germicidal disinfection.
- The lidar scans at 1.10 m, so obstacles below that height are invisible to navigation.
- Collection is confirmed by staff (button or Rovo); a tray sensor or bedside button is future work.
- One robot, tested in a mapped room of about 4 × 3.7 m.

## Team
ARM 2026 team, KNUST Obuasi Campus: Isaac Boateng, Wesley Akanyako, Samuel Opoku, Owusu Michael Boamah, Baidoo James, Paul Quansah. Supervisor: Dr Twumasi.

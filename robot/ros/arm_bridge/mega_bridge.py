#!/usr/bin/env python3
"""
ARM 2026 — Mega serial bridge.

Owns /dev/ttyACM0. Nothing else may open it, so every conversation with the
Mega goes through this node.

  up    ODOM x y th vx vy w      -> /odom  +  odom->base_link TF
        SENSORS ...              -> /arm/telemetry (JSON)
        STATE ... mode:AUTO      -> /arm/telemetry (JSON, includes drive mode)
        BOOT                     -> counted as an unexpected Mega restart
  down  /cmd_vel                 -> CMD vx vy w
        /arm/command             -> raw line (TRAY / RELAY / BAY / R)

Saved bed locations are owned HERE, not by any browser:
        /arm/locations_set       <- a dashboard sends the complete new list
        /arm/locations           -> the list, re-published every 2 s, so a
                                    dashboard opened at any time receives it
        stored in /ws/locations.json, beside the saved map, so it survives restarts

Never name a method `handle` on an rclpy Node subclass — it shadows
Node.handle and the node dies with a context-manager TypeError.
"""

import json
import math
import os
import threading
import time

import rclpy
import serial
from geometry_msgs.msg import Quaternion, TransformStamped, Twist
from nav_msgs.msg import Odometry
from rclpy.node import Node
from rclpy.qos import DurabilityPolicy, QoSProfile, ReliabilityPolicy
from std_msgs.msg import String
from tf2_ros import TransformBroadcaster


def num(tok):
    """Parse a number, returning None for the Mega's '--' placeholder."""
    try:
        return float(tok)
    except (TypeError, ValueError):
        return None


class MegaBridge(Node):
    def __init__(self):
        super().__init__('mega_bridge')
        self.declare_parameter('port', '/dev/ttyACM0')
        self.declare_parameter('baud', 115200)
        self.declare_parameter('publish_tf', True)
        self.declare_parameter('locations_file', '/ws/locations.json')

        self.port = self.get_parameter('port').value
        self.baud = int(self.get_parameter('baud').value)
        self.publish_tf = bool(self.get_parameter('publish_tf').value)
        self.loc_file = self.get_parameter('locations_file').value

        self.ser = serial.Serial(self.port, self.baud, timeout=0.05)
        self.get_logger().info('Opened %s at %d - waiting for Mega reset'
                               % (self.port, self.baud))
        time.sleep(2.0)
        self.ser.reset_input_buffer()

        self.wlock = threading.Lock()
        self.rxbuf = ''
        self.count = 0
        self.telemetry = {'boots': 0}   # accumulates SENSORS + STATE
        self.locations = self.load_locations()

        self.odom_pub = self.create_publisher(Odometry, 'odom', 20)
        self.tel_pub = self.create_publisher(String, '/arm/telemetry', 10)
        self.tf_br = TransformBroadcaster(self)

        self.create_subscription(Twist, 'cmd_vel', self.on_cmd, 10)
        self.create_subscription(String, '/arm/command', self.on_raw, 10)

        # bed locations: latched-style QoS plus a periodic re-publish, so every
        # dashboard gets the list whenever it connects
        loc_qos = QoSProfile(depth=1, reliability=ReliabilityPolicy.RELIABLE,
                             durability=DurabilityPolicy.TRANSIENT_LOCAL)
        self.loc_pub = self.create_publisher(String, '/arm/locations', loc_qos)
        self.create_subscription(String, '/arm/locations_set', self.on_locations_set, 10)
        self.create_timer(2.0, self.publish_locations)
        self.publish_locations()

        self.create_timer(0.01, self.poll_serial)
        self.create_timer(1.0, self.push_telemetry)
        self.get_logger().info('Bridge running')

    # ---------------- outbound ----------------

    # ---------------- bed locations ----------------

    def load_locations(self):
        try:
            with open(self.loc_file) as f:
                data = json.load(f)
            locs = data.get('list', []) if isinstance(data, dict) else []
            self.get_logger().info('Loaded %d saved locations from %s' % (len(locs), self.loc_file))
            return locs
        except FileNotFoundError:
            self.get_logger().info('No saved locations yet (%s)' % self.loc_file)
        except Exception as e:
            self.get_logger().warn('Could not read %s: %s' % (self.loc_file, e))
        return []

    def on_locations_set(self, msg):
        """A dashboard sends the complete new list after a save, rename or delete."""
        try:
            inc = json.loads(msg.data).get('list')
        except Exception:
            self.get_logger().warn('rejected locations update: not valid JSON')
            return
        if not isinstance(inc, list):
            return
        clean = []
        for e in inc:
            try:
                clean.append({'name': str(e['name'])[:40], 'x': float(e['x']),
                              'y': float(e['y']), 'th': float(e.get('th', 0.0))})
            except (KeyError, TypeError, ValueError):
                continue
        self.locations = clean
        try:                                   # write atomically: never leave a half file
            tmp = self.loc_file + '.tmp'
            with open(tmp, 'w') as f:
                json.dump({'list': clean}, f, indent=1)
            os.replace(tmp, self.loc_file)
        except Exception as e:
            self.get_logger().warn('Could not save locations: %s' % e)
        self.get_logger().info('Saved %d locations' % len(clean))
        self.publish_locations()

    def publish_locations(self):
        msg = String()
        msg.data = json.dumps({'list': self.locations})
        self.loc_pub.publish(msg)

    def write_line(self, line):
        with self.wlock:
            try:
                self.ser.write(line.encode('ascii'))
            except Exception as e:
                self.get_logger().warn('write failed: %s' % e)

    def on_cmd(self, msg):
        self.write_line('CMD %.4f %.4f %.4f\n'
                        % (msg.linear.x, msg.linear.y, msg.angular.z))

    def on_raw(self, msg):
        """Plain-text control lines from the dashboard."""
        line = msg.data.strip()
        if not line:
            return
        allowed = ('TRAY', 'RELAY', 'BAY', 'ESTOP', 'R')
        if not line.split()[0] in allowed:
            self.get_logger().warn('rejected command: %s' % line)
            return
        self.get_logger().info('-> %s' % line)
        self.write_line(line + '\n')

    # ---------------- inbound ----------------

    def poll_serial(self):
        try:
            n = self.ser.in_waiting
            if n:
                self.rxbuf += self.ser.read(n).decode('ascii', errors='ignore')
        except Exception as e:
            self.get_logger().warn('serial lost (%s) - reopening' % e)
            self.reopen()
            return
        while '\n' in self.rxbuf:
            line, self.rxbuf = self.rxbuf.split('\n', 1)
            self.parse_line(line.strip())

    def reopen(self):
        try:
            self.ser.close()
        except Exception:
            pass
        time.sleep(1.0)
        try:
            self.ser = serial.Serial(self.port, self.baud, timeout=0.05)
            self.rxbuf = ''
            self.get_logger().info('serial reopened')
        except Exception:
            pass

    def parse_line(self, line):
        if line.startswith('ODOM'):
            self.parse_odom(line)
        elif line.startswith('SENSORS'):
            self.parse_sensors(line)
        elif line.startswith('STATE'):
            self.parse_state(line)
        elif line.startswith('BOOT'):
            # the Mega restarted while the bridge was running: usually a supply
            # dip under motor load, which shows up as the robot pulsing
            self.telemetry['boots'] = self.telemetry.get('boots', 0) + 1
            self.get_logger().warn('Mega restarted (%d since bridge start) - check the supply'
                                   % self.telemetry['boots'])

    # ---------------- odometry ----------------

    def parse_odom(self, line):
        p = line.split()
        if len(p) != 7:
            return
        try:
            x, y, th, vx, vy, w = [float(v) for v in p[1:]]
        except ValueError:
            return

        now = self.get_clock().now().to_msg()
        q = Quaternion()
        q.z = math.sin(th * 0.5)
        q.w = math.cos(th * 0.5)

        o = Odometry()
        o.header.stamp = now
        o.header.frame_id = 'odom'
        o.child_frame_id = 'base_link'
        o.pose.pose.position.x = x
        o.pose.pose.position.y = y
        o.pose.pose.orientation = q
        o.twist.twist.linear.x = vx
        o.twist.twist.linear.y = vy
        o.twist.twist.angular.z = w
        for i in (0, 7):
            o.pose.covariance[i] = 0.02
            o.twist.covariance[i] = 0.02
        o.pose.covariance[35] = 0.05
        o.twist.covariance[35] = 0.05
        self.odom_pub.publish(o)

        if self.publish_tf:
            t = TransformStamped()
            t.header.stamp = now
            t.header.frame_id = 'odom'
            t.child_frame_id = 'base_link'
            t.transform.translation.x = x
            t.transform.translation.y = y
            t.transform.rotation = q
            self.tf_br.sendTransform(t)

        self.count += 1
        if self.count % 200 == 0:
            self.get_logger().info('odom x=%.3f y=%.3f th=%.3f' % (x, y, th))

    # ---------------- telemetry ----------------

    def parse_sensors(self, line):
        """SENSORS body:36.8 food:24/55 med:23/52 rc:OK

        No BAT field any more: the INA219 could not carry the robot's current
        and has been removed from the hardware.
        """
        t = self.telemetry
        for tok in line.split()[1:]:
            if tok.startswith('body:'):
                t['body'] = num(tok[5:])
            elif tok.startswith('food:'):
                a = tok[5:].split('/')
                if len(a) == 2:
                    t['food_t'], t['food_h'] = num(a[0]), num(a[1])
            elif tok.startswith('med:'):
                a = tok[4:].split('/')
                if len(a) == 2:
                    t['med_t'], t['med_h'] = num(a[0]), num(a[1])
            elif tok.startswith('rc:'):
                t['rc'] = (tok[3:] == 'OK')

    def parse_state(self, line):
        """STATE medtray:1 foodtray:0 floor:0 san:0 uv:0 empty:0 estop:0"""
        t = self.telemetry
        keymap = {
            'medtray': 'med_tray', 'foodtray': 'food_tray',
            'floor': 'floor', 'san': 'san',
            'uv': 'uv', 'empty': 'empty', 'estop': 'estop',
            'dis': 'floor',          # older firmware called the floor lamp DIS
        }
        for tok in line.split()[1:]:
            if ':' not in tok:
                continue
            k, v = tok.split(':', 1)
            if k in keymap:
                t[keymap[k]] = (v == '1')
            elif k == 'mode':
                t['mode'] = v              # 'AUTO' or 'MANUAL'

    def push_telemetry(self):
        if not self.telemetry:
            return
        msg = String()
        msg.data = json.dumps(self.telemetry)
        self.tel_pub.publish(msg)


def main():
    rclpy.init()
    node = MegaBridge()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        try:
            node.ser.write(b'CMD 0 0 0\n')
            node.ser.close()
        except Exception:
            pass
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()

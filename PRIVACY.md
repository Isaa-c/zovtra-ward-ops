# Zovtra Ward Ops: Privacy Policy

Last updated: 11 December 2026

Zovtra Ward Ops ("the app") is a Jira app made by Zovtra Robotics (Kumasi, Ghana). It connects a hospital ward robot to Jira and Rovo. This policy explains what the app handles and where it goes.

## What the app stores
- **Robot readings:** patient body temperature from the robot's contactless sensor, medicine and food bay temperature and humidity, tray, floor, sanitiser and UV status, and the robot's named locations (for example "Bed 1").
- **Delivery requests:** destination, tray and an optional short note.
- **Activity:** alerts, delivery updates and shift report summaries.
- **Settings:** the chosen Jira project, the robot mode and a secret robot token.

The app does **not** store patient names, Atlassian account IDs, email addresses or any other personal profile data. Readings are linked to bed or location names only. Please do not type patient names into delivery notes.

## Where it is stored
All data is kept in Forge storage on Atlassian's own cloud infrastructure, inside your Atlassian site's installation of the app. Zovtra Robotics runs no servers of its own and cannot see your data.

The app creates Jira work items (alerts, deliveries, shift reports) in the Jira project you choose. A delivery is created as the staff member who requested it, so Jira's Reporter field and history show who asked. That record is kept by Jira, not by the app, and follows your site's normal Jira permissions and retention.

## Data shared with the robot
When live mode is on, your robot sends readings to the app over HTTPS using its secret token. The robot receives only the next delivery instruction (for example "Take the medicine to Bed 1") and a stop flag. Nothing else leaves Atlassian.

## How long it is kept
- Readings: the most recent 360 samples (about 6 hours).
- Activity: the most recent 200 events.
- Deliveries: the most recent 50.

Older entries are removed automatically. All app storage is deleted when the app is uninstalled. Jira work items stay in your project until you delete them.

## Rovo
When you use the Ward Robot agent, Rovo calls the app's actions to read the latest data or queue a delivery. Rovo's own data handling is covered by Atlassian's policies.

## Contact
Isaac Boateng, Zovtra Robotics: iboateng15840@gmail.com

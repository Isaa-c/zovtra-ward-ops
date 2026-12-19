# Codegeist 2026 submission kit: Zovtra Ward Ops

Deadline: Tuesday 22 December 2026, 12:00 PM PT (8:00 PM Ghana time). Aim to submit by 20 December.

## Devpost form

**Project name:** Zovtra Ward Ops

**Tagline:** A real hospital ward robot that reports to Jira and takes orders from Rovo, so nurses stay out of the isolation room.

**Category:** Apps for Specialized Industries (healthcare)

**Bonus prizes:** Best Agents (Rovo: `rovo:agent` with 8 `action` modules), Best app with Atlassian MCP (`rovo:mcp` exposing 6 actions as tools)

**Links:** GitHub https://github.com/Isaa-c/zovtra-ward-ops , installation link (below), video (YouTube, public)

### Inspiration
In infectious disease wards every trip into the room costs protective equipment and exposure risk, yet nurses still walk in to deliver tablets and meals and to check a temperature. At KNUST in Ghana our team built a semi-autonomous ward robot that makes those trips: it maps the ward, drives to a bed, opens a medicine or food tray and measures the patient's temperature without contact. What it lacked was context: its readings and deliveries lived on a robot dashboard that the rest of the hospital's work never saw, and nobody could tell who asked for a delivery or whether the patient actually took it.

### What it does
Zovtra Ward Ops puts the robot inside the team's Jira and Rovo:
- **Ward Robot tab** in a Jira project: live patient temperature, medicine bay temperature and humidity, 15-minute trends and a chart; send the robot to a bed with medicine, food, or both; stop it; see every event.
- **A Jira work item for every delivery, created as the nurse who asked**, so the Reporter shows who requested it. The robot comments as it drives, arrives and finishes, and moves the item to Done.
- **The robot waits at the bed until the item is collected.** The tray stays open until someone clicks **Collected** in Jira or tells Rovo "the patient has taken it". The robot warns, closes the tray and returns. If nobody confirms within 6 minutes, it closes the tray, comes back, and the work item stays open as *not collected* for a nurse to follow up. Medicine and food go in one trip, one tray at a time, each confirmed separately.
- **Automatic alert work items** for fever readings, medicine stored out of range (25 °C or 30 °C limit to match the labels), emergency stops and shift reports.
- **Ward Robot Rovo agent**: "How is the patient doing?", "Take the medicine and food to Bed 1", "The patient has taken it", "Stop the robot", "Write the shift report". It reads fresh data through actions, explains trends in plain words and confirms bed and tray before dispatching.
- **Rovo MCP tools**: status, trends, activity, queue, dispatch and confirm collection, for any custom agent.
- **Demo mode** with a realistic simulated robot, so judges can try every feature in a few minutes. Only the robot is simulated; the Jira work items, alerts, agent and MCP tools are real.

### How we built it
- **Forge app** (Node 22): UI Kit `jira:projectPage`, a token-protected dynamic `webtrigger` for the robot, a `scheduledTrigger`, a `rovo:agent`, 8 `action` modules and a `rovo:mcp` module. State in Forge KVS, robot token as a KVS secret. Deliveries and confirmations are written to Jira as the signed-in user; robot updates as the app. The app stores no account IDs or patient names.
- **Clinical rules are code, not the language model**: 38.0 °C for 3 readings, medicine bay out of range for 10 minutes, cooldowns. The agent explains; the code decides.
- **The physical robot**: Arduino UNO Q running ROS 2 Jazzy, slam_toolbox and Nav2, an Arduino Mega 2560 for mecanum drive, trays and sensors (MLX90614, DHT11), RPLIDAR C1. Its onboard **Ward Agent** turns a request into a plan with NVIDIA Nemotron and checks every step in code before anything moves (known places only, one tray at a time, never drive with a tray open, wait for collection, warn before closing).
- **The bridge** (`robot/zovtra_bridge.py`) links the two: readings every minute, deliveries, Collected and Stop forwarded to the robot, each step reported back to Jira.
- **Tested**: 142 automated checks on the app, plus bridge and agent checks with a fake ROS 2, and live deliveries on the real robot (see docs/ROBOT.md).

### Challenges
- The robot's clock jumps hours ahead at power-on (no battery clock), which silently broke localisation. The start script now waits for the time to sync.
- The first live delivery was refused by the robot's own safety check: the AI planned to drive back with the tray open. We kept the check and made the instruction spell out the safe order.
- The tray used to close on a timer whether or not the patient had taken the item. We redesigned delivery around confirmation, with a timeout and a follow-up work item.
- A delivery left over from a shutdown blocked the queue; the app now closes deliveries the robot can no longer finish and says why in Jira.
- Keeping Forge storage use low enough for a robot that checks in every few seconds.

### Accomplishments
A real robot from a Ghanaian university lab now takes orders from Jira and Rovo. On 12 December a nurse request in Jira sent it to Bed 2 with medicine and food in one trip; it waited at the bed, closed each tray after **Collected**, came back, and the Jira work item closed itself with the full story in its comments.

### What we learned
Context is the missing piece in hospital robotics: the robot already knew the patient was warming up, but nobody planning the shift could see it, and nobody could prove the patient received their medicine.

### What's next
A tray sensor or bedside button so patients confirm collection themselves, Confluence handover pages, Jira Service Management requests for pharmacy restocking, multi-robot fleets and a Marketplace listing under Zovtra Robotics.

### Built with
forge, jira, rovo, rovo-mcp, ui-kit, javascript, node.js, ros2, nav2, python, arduino, nvidia-nemotron

### Testing instructions for judges
1. Open the [installation link](https://developer.atlassian.com/console/install/a9fc8f73-85b9-4d03-9182-ada83c4a62ef?signature=AYABeJfrTjlahZAbLdW8kBlbSXAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4CRUFppgWPt6VWkqkDFoEAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDO0nTEeVQ7FEKjxOmQIBEIA7YRijrGZLtHTpyM%2BBPz0XTQ90bDC0K5vKMS8STb60MWixLPXwIYoRVV%2FzLMX2ZYnj0boiz8Bd5proQywAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENifbkaxlGNKM5D8LSDhVAAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMedijeoRt4zo7b%2B7RAgEQgDt39W%2BBGycRD0QJeObAJiJ4xEEpLlHSQTBMub5VwcSuvf7mp5odro2nvglpBJ5uYhC5ii9ccZAU4vKNeQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWG1IpzCw2O0D%2FY9nsdXmWAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx9RZ58X9LTetCyIeECARCAOxeAqHb9P7UELh6Z2XnUvSXBiqVPxMH0MLVaH6rXOZWsdi9SBNNnv4n6gQQjHjKTuZb%2Fsin%2BhuIR1%2BKHAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJn2%2BQoTZHOYmfVrk1DmTKn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK0n6N8QJNw6MIvpC0%2BZzvfohnjS96W3XVdUO4bcU6bzHjDIC8VovjtFB9aoME7ZvGBoDKGrx4PfmovyLrNj0vXG1g%3D&product=jira) and install on a Jira site with Rovo.
2. Open any project, select the **Ward Robot** tab, then **Use this project**.
3. **Deliveries** tab: send the robot to **Bed 1** with **Medicine and food**. A work item is created.
4. After about a minute a blue *Robot waiting at Bed 1* message appears. Click **Medicine collected**; about 15 seconds later the food tray opens: click **Food collected**. The work item gets the robot comments and your confirmations, then moves to Done.
5. **Rovo** > **Ward Robot** agent: "How is the patient doing?", "Take the food to Bed 2", then once it arrives "The patient has taken it", and "Write the shift report".
6. To see the safety net, send a delivery and do not confirm: after 6 minutes at the bed it is marked *not collected* and the work item stays open.
7. **Robot connection** > **Demo** resets the simulated robot. The page pauses its refresh after 10 idle minutes; click **Resume live view**.

## Demo video (under 5 minutes, public on YouTube)

| Time | Show | Say |
|---|---|---|
| 0:00 to 0:25 | The real robot in the ward room | Nurses enter isolation rooms for routine trips. Our KNUST team built this robot to make them. |
| 0:25 to 0:50 | Ward Robot tab in Jira, Live robot: readings, trends | Now the robot reports into Jira, where the ward's work lives. |
| 0:50 to 1:40 | Rovo: "Take the medicine and food to Bed 2", confirm. Cut to the robot driving off. | A nurse asks in plain words; the robot's own agent plans the trip and checks it is safe. |
| 1:40 to 2:30 | Robot at the bed, medicine tray opens. Jira shows *Robot waiting at Bed 2*. Click **Medicine collected**; tray warns and closes; food tray opens; **Food collected**. | The robot never leaves until the patient has taken each item. |
| 2:30 to 3:10 | Robot returns. Work item: Reporter is the nurse, robot comments, confirmations, Done. | Every delivery is traceable: who asked, when it arrived, who confirmed. |
| 3:10 to 3:40 | Safety: the WARD-13 item refused by the safety check; Stop robot; a *not collected* item | The AI proposes, the code decides. |
| 3:40 to 4:10 | Fever alert work item and shift report; Rovo Studio showing the MCP tools | Alerts follow fixed limits; handover in one click; tools reusable by any agent. |
| 4:10 to 4:40 | Architecture: robot > bridge > web trigger > Forge > Jira and Rovo. Demo mode for judges. | Install it with the link; demo mode simulates only the robot. |

Rules: no copyrighted music, no third-party trademarks beyond Atlassian products, show only features that work, no tokens or keys on screen.

## Checklist
- [x] App deployed to **production** and installed on the demo site
- [x] Sharing turned on; installation link always installs the latest production version
- [x] GitHub repository public, with docs/ROBOT.md and robot code
- [ ] Robot photo and screenshots uploaded to the `docs` folder on GitHub (robot.jpg, jira-delivery.png, rovo-chat.png)
- [ ] Video uploaded to YouTube as **Public**, under 5 minutes
- [ ] Devpost form complete: category, both bonus prizes, team members added
- [ ] After submitting: no untested production deploys until judging ends (3 February 2027)

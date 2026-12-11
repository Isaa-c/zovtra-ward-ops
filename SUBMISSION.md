# Codegeist 2026 submission kit: Zovtra Ward Ops

Deadline: Tuesday 22 December 2026, 12:00 PM PT (8:00 PM Ghana time).

## Devpost form

**Project name:** Zovtra Ward Ops

**Tagline:** A hospital ward robot that reports to Jira and takes orders from Rovo, so nurses stay out of the isolation room.

**Category:** Apps for Specialized Industries (healthcare)

**Bonus prizes:** Best Agents (Rovo: `rovo:agent` with 7 `action` modules), Best app with Atlassian MCP (`rovo:mcp` exposing 5 actions as tools)

### Inspiration
In infectious disease wards every trip into the room costs protective equipment and exposure risk, yet nurses still walk in to deliver tablets and meals and to check a temperature. At KNUST in Ghana our team built a semi-autonomous ward robot that does those trips: it navigates to a bed, opens a medicine or food tray, and measures the patient's temperature without contact. What it lacked was context: the robot's readings and deliveries lived on a robot dashboard that the rest of the hospital's work never saw.

### What it does
Zovtra Ward Ops puts the robot inside the team's Jira and Rovo:
- **Ward Robot tab** in a Jira project: live patient temperature, medicine bay temperature and humidity, 15-minute trends and a chart; send the robot to a bed; stop it; see every event.
- **Automatic Jira work items** for fever alerts, medicine stored out of range, emergency stops, every delivery and every shift report. The robot comments on its delivery item when it arrives and moves it to Done when it finishes, so the ward has an audit trail of who sent what, where and when.
- **Ward Robot Rovo agent**: nurses ask "How is the patient doing?" or "Take the medicine to Bed 1". The agent reads fresh data through actions, explains trends in plain words, confirms bed and tray before dispatching, and writes the handover report.
- **Rovo MCP tools**: the same capabilities are exposed through `rovo:mcp` for any custom agent in Rovo Studio.
- **Demo mode** with a realistic simulated robot, so anyone can install and test it in two minutes.

### How we built it
- Forge app (Node 22) with a UI Kit `jira:projectPage`, a token-protected dynamic `webtrigger` for the robot, a 5-minute `scheduledTrigger`, a `rovo:agent`, 7 `action` modules and a `rovo:mcp` module. State is kept in Forge KVS; the robot token is a KVS secret. Work items are created, commented and transitioned with the Jira REST API as the app.
- Clinical alert rules are deterministic code, not the language model: 38.0 °C for 3 readings, medicine bay above 25 °C or 70 % for 10 minutes, with cooldowns. The agent explains; the code decides.
- The physical robot runs ROS 2 Jazzy on an Arduino UNO Q with an Arduino Mega 2560 for motors and sensors (MLX90614 body temperature, DHT11 bay climate) and Nav2 for navigation. A small ROS 2 bridge (`robot/zovtra_bridge.py`) posts readings every minute, polls for deliveries every 5 seconds, hands each delivery to the robot's onboard Ward Agent (which plans the route and applies safety checks such as never driving with a tray open), and reports progress back to Jira.
- 67 automated backend checks run with Forge APIs mocked, covering alert rules, trends, the delivery life cycle in demo and live modes, the web trigger's token check, stop handling and offline detection.

### Challenges
- Keeping clinical decisions out of the language model while still letting nurses talk to the robot naturally.
- Making a demo that behaves like a real ward (fever episodes, a warm medicine bay, deliveries that take time) without hardware, and deterministic enough to test.
- One-at-a-time delivery dispatch with stop always winning, across a web trigger that the robot polls over an unreliable hospital network.

### Accomplishments
A real robot from a Ghanaian university lab now reports into Jira; a nurse can send medicine from Rovo chat and watch the Jira item close itself when the tray is delivered.

### What we learned
Context is the missing piece in hospital robotics: the robot already knew the patient was warming up, but nobody planning the shift could see it.

### What's next
Confluence handover pages, Jira Service Management requests for pharmacy restocking, multi-robot fleets and a Marketplace listing under Zovtra Robotics.

### Built with
forge, jira, rovo, rovo-mcp, ui-kit, javascript, node.js, ros2, python, arduino, nav2

### Testing instructions for judges
1. Open the [installation link](https://developer.atlassian.com/console/install/a9fc8f73-85b9-4d03-9182-ada83c4a62ef?signature=AYABeJfrTjlahZAbLdW8kBlbSXAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4CRUFppgWPt6VWkqkDFoEAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDO0nTEeVQ7FEKjxOmQIBEIA7YRijrGZLtHTpyM%2BBPz0XTQ90bDC0K5vKMS8STb60MWixLPXwIYoRVV%2FzLMX2ZYnj0boiz8Bd5proQywAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENifbkaxlGNKM5D8LSDhVAAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMedijeoRt4zo7b%2B7RAgEQgDt39W%2BBGycRD0QJeObAJiJ4xEEpLlHSQTBMub5VwcSuvf7mp5odro2nvglpBJ5uYhC5ii9ccZAU4vKNeQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWG1IpzCw2O0D%2FY9nsdXmWAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx9RZ58X9LTetCyIeECARCAOxeAqHb9P7UELh6Z2XnUvSXBiqVPxMH0MLVaH6rXOZWsdi9SBNNnv4n6gQQjHjKTuZb%2Fsin%2BhuIR1%2BKHAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJn2%2BQoTZHOYmfVrk1DmTKn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK0n6N8QJNw6MIvpC0%2BZzvfohnjS96W3XVdUO4bcU6bzHjDIC8VovjtFB9aoME7ZvGBoDKGrx4PfmovyLrNj0vXG1g%3D&product=jira) and install on a Jira site with Rovo.
2. Open any project, select the **Ward Robot** tab, then **Use this project**.
3. **Deliveries** tab: send the robot to **Bed 1** with **Medicine**. A work item appears; after about 90 seconds refresh: it has robot comments and is Done.
4. **Rovo** > **Ward Robot** agent: "How is the patient doing?", "Take the food to Bed 2", "Write the shift report".
5. **Robot connection** > **Demo** resets the simulated robot.

## Demo video (under 5 minutes, public on YouTube)

| Time | Show | Say |
|---|---|---|
| 0:00 to 0:30 | The real robot in the lab, tray opening | The problem: nurses enter isolation rooms for routine trips. Our KNUST team built this robot. |
| 0:30 to 1:00 | Robot dashboard, then Jira | The robot knew the patient was warming up, but the ward's work in Jira never saw it. |
| 1:00 to 2:00 | Ward Robot tab: readings, trend words, chart, fever alert work item | Alerts follow fixed clinical limits in code; each one becomes a Jira work item. |
| 2:00 to 3:00 | Rovo agent: "How is the patient doing?", then "Take the medicine to Bed 1" with confirmation | The agent reads live data, explains trends and confirms bed and tray before sending. |
| 3:00 to 3:45 | Delivery work item: robot comments, moves to Done. If possible, the real robot driving to the bed. | Every delivery leaves an audit trail. |
| 3:45 to 4:15 | Shift report work item; Rovo Studio showing the MCP tools | Handover in one click; tools reusable by any agent. |
| 4:15 to 4:45 | Architecture slide: robot > bridge > web trigger > Forge > Jira and Rovo | Forge modules used; all data stays in the customer's site. |

Rules: no copyrighted music, no third-party trademarks beyond Atlassian products, show only features that work.

## Checklist
- [ ] App deployed to **production** and installed on the demo site
- [x] Sharing turned on in the Developer console; installation link copied (production, 11 Dec 2026 20:00 UTC)
- [ ] Video uploaded to YouTube as **Public**, under 5 minutes
- [ ] Devpost form complete, category and both bonus prizes selected
- [ ] Optional: GitHub repository public (remove any `zovtra.env`)
- [ ] Revoke the old NVIDIA key that was shared in chat; create a new one for the robot

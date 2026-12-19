# Zovtra Ward Ops

**Ward robot context in Jira and Rovo.** Zovtra Ward Ops connects an autonomous hospital ward robot to Jira so nurses in isolation wards can see the patient's readings, send medicine and food deliveries, and get shift reports without walking into the infectious area.

Built by Zovtra Robotics (Ghana) for Codegeist 2026, category **Apps for Specialized Industries**, bonus tracks **Best Agents (Rovo)** and **Best app with Atlassian MCP**.

> **This runs a real robot.** See [**The real robot**](docs/ROBOT.md): hardware, the onboard Ward Agent, and the deliveries we ran from Jira on the physical robot in December 2026.

## What it does

| Where | What |
|---|---|
| **Ward Robot tab** (Jira project page) | Live patient temperature, medicine bay temperature and humidity with 15-minute trends and a chart; send the robot to a bed with the medicine or food tray; stop the robot; activity log; shift report button. |
| **Jira work items** | Created automatically for fever alerts, medicine bay out of range, low battery, emergency stop, every delivery and every shift report. The robot comments on delivery items when it arrives and moves them to Done when finished. |
| **Ward Robot agent** (Rovo) | "How is the patient doing?", "Summarise the last hour", "Take the medicine and food to Bed 1", "The patient has taken it", "Stop the robot", "Write the shift report". The agent reads fresh data through 8 actions and confirms the bed and tray before dispatching. |
| **Rovo MCP** | The status, trends, activity, queue and dispatch actions are exposed as MCP tools (`rovo:mcp`) for custom agents in Rovo Studio. |
| **Robot web trigger** | The real robot (ROS 2) posts readings every minute and collects deliveries every few seconds over a token-protected web trigger. |

Alerts use fixed clinical limits, never the language model: patient at or above 38.0 °C for 3 readings in a row, medicine bay above 25 °C (or 30 °C, set under Robot connection to match "store below 30 °C" labels) or 70 % humidity for 10 minutes, battery under 20 %. Each alert type has a 30-minute cooldown.

## Try it without a robot (demo mode)

The app starts in **Demo** mode: a simulated ward robot produces realistic readings (including a fever episode and a warm medicine bay in each 4-hour cycle) and drives to the bed in about a minute, then waits there with the tray open.

**Medicine, food, or both in one trip.** With both, the robot opens the medicine tray first, then the food tray, one at a time.

**At the bed the robot waits for collection.** Each tray stays open until someone clicks **Collected** (or tells Rovo the patient has taken it). The robot then warns, closes the tray and returns. If nobody confirms within 6 minutes it closes the tray, returns, and the work item stays open as *not collected* for a nurse to follow up.

**Only the robot is simulated.** Everything else is the real app working on your site: alert rules and cooldowns, Jira work items created (deliveries as the requesting user), robot comments and transitions to Done, shift reports, the Rovo agent and its actions, and the MCP tools. Switching to **Live** swaps the simulator for a real robot over the web trigger, with the same code path from there on.

1. Install the app on a Jira site with Rovo using the [installation link](https://developer.atlassian.com/console/install/a9fc8f73-85b9-4d03-9182-ada83c4a62ef?signature=AYABeJfrTjlahZAbLdW8kBlbSXAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB4CRUFppgWPt6VWkqkDFoEAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDO0nTEeVQ7FEKjxOmQIBEIA7YRijrGZLtHTpyM%2BBPz0XTQ90bDC0K5vKMS8STb60MWixLPXwIYoRVV%2FzLMX2ZYnj0boiz8Bd5proQywAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgENifbkaxlGNKM5D8LSDhVAAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMedijeoRt4zo7b%2B7RAgEQgDt39W%2BBGycRD0QJeObAJiJ4xEEpLlHSQTBMub5VwcSuvf7mp5odro2nvglpBJ5uYhC5ii9ccZAU4vKNeQAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAWG1IpzCw2O0D%2FY9nsdXmWAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAx9RZ58X9LTetCyIeECARCAOxeAqHb9P7UELh6Z2XnUvSXBiqVPxMH0MLVaH6rXOZWsdi9SBNNnv4n6gQQjHjKTuZb%2Fsin%2BhuIR1%2BKHAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJn2%2BQoTZHOYmfVrk1DmTKn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK0n6N8QJNw6MIvpC0%2BZzvfohnjS96W3XVdUO4bcU6bzHjDIC8VovjtFB9aoME7ZvGBoDKGrx4PfmovyLrNj0vXG1g%3D&product=jira).
2. Open any Jira project, select the **Ward Robot** tab, then **Use this project**.
3. Watch the readings, open the **Deliveries** tab and send the robot to **Bed 1** with **Medicine and food**. A Jira work item is created. After about a minute a blue *Robot waiting at Bed 1* message appears: click **Medicine collected**, then (about 15 seconds later) **Food collected**. The work item gets the robot's comments and your confirmations, then moves to Done.
4. Open **Rovo**, pick the **Ward Robot** agent and try: "How is the patient doing?", "Take the food to Bed 2", then once it arrives "The patient has taken it".
5. **Robot connection > Demo** resets the simulation at any time.

## Connect a real robot (live mode)

1. In **Robot connection**, select **Live**, then **Show connection details**.
2. On the robot, create `/ws/agent/zovtra.env` with `ZOVTRA_URL=` and `ZOVTRA_TOKEN=` from that tab.
3. Run `python3 robot/zovtra_bridge.py` inside the ROS 2 environment. It reads `/arm/telemetry` and `/arm/locations`, sends deliveries to the robot's Ward Agent on `/arm/agent/request` (which plans the route and applies its own safety checks), reports progress from `/arm/agent/reply`, forwards stops to `/arm/agent/cancel` and collection confirmations to `/arm/agent/collected`.

## Build and deploy

```
npm install
forge register
forge deploy
forge install --product jira --site <your-site>.atlassian.net
npm test            # 142 checks on the Forge app, Forge APIs mocked
npm run test:robot  # bridge and Ward Agent with a fake ROS 2
```

## Code map

- `manifest.yml`: project page, web trigger, 5-minute scheduled trigger, Rovo agent, 8 actions, Rovo MCP.
- `src/index.js`: web trigger, scheduled trigger, Rovo action handlers, UI resolvers.
- `src/lib/core.js`: alert rules, trends, task logic, shift report (pure functions).
- `src/lib/service.js`: shared service used by the robot, UI, Rovo and scheduler.
- `src/lib/demo.js`: deterministic demo robot.
- `src/lib/jira.js`: Jira REST calls (as the app, or as the nurse for deliveries and confirmations).
- `src/frontend/index.jsx`: UI Kit dashboard.
- `src/prompts/agent-prompt.txt`: Rovo agent instructions.
- `robot/zovtra_bridge.py`: ROS 2 bridge for the physical robot.
- `robot/ward_agent.py`: the robot's onboard Ward Agent (Nemotron plans, code checks every step).
- `docs/ROBOT.md`: the physical robot and the tests we ran on it.
- `test/robot/`: bridge and agent checks with a fake ROS 2.

## Data and safety

- Data lives in Forge storage inside the customer's Atlassian site. No external services are called by the app.
- The robot token is stored as a Forge secret and can be rotated from the UI.
- The agent gives information, not diagnoses, and is told never to suggest drugs or doses.
- Stopping the robot is always allowed and needs no confirmation.

MIT licence.

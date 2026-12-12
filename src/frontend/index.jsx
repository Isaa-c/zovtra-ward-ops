import React, { useEffect, useState, useCallback } from 'react';
import ForgeReconciler, {
  Box, Stack, Inline, Heading, Text, Strong, Lozenge, Button, ButtonGroup, DynamicTable, LineChart,
  SectionMessage, Select, Label, Textfield, Spinner, Link, Tabs, TabList, Tab, TabPanel, Code, xcss,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

let siteUrlCache = null;
async function hostSiteUrl() {
  if (siteUrlCache) return siteUrlCache;
  try {
    const ctx = await view.getContext();
    siteUrlCache = ctx?.siteUrl || null;
  } catch {
    siteUrlCache = null;
  }
  return siteUrlCache;
}

const card = xcss({
  padding: 'space.200',
  borderRadius: 'border.radius.200',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface',
  minWidth: '170px',
});

const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
const sevLozenge = { critical: 'removed', warning: 'moved', info: 'default' };
const taskLozenge = { queued: 'new', sent: 'inprogress', moving: 'inprogress', arrived: 'inprogress', done: 'success', failed: 'removed', cancelled: 'default' };
const REFRESH_MS = 20000;
const IDLE_PAUSE_MS = 10 * 60000;

const trayName = { MED: 'Medicine', FOOD: 'Food', BOTH: 'Medicine and food' };

function Stat({ label, trend, unit, alert }) {
  const value = trend ? `${trend.now}${unit}` : 'No reading';
  const sub = trend ? `${trend.word} (${trend.change >= 0 ? '+' : ''}${trend.change}) in ${trend.windowMin} min` : ' ';
  return (
    <Box xcss={card}>
      <Stack space="space.050">
        <Text size="small">{label}</Text>
        <Inline space="space.100" alignBlock="center">
          <Heading size="large">{value}</Heading>
          {alert ? <Lozenge appearance="removed">check</Lozenge> : null}
        </Inline>
        <Text size="small">{sub}</Text>
      </Stack>
    </Box>
  );
}

function IssueLink({ k, site }) {
  if (!k) return <Text>-</Text>;
  // Built from the site address, so items saved with an old link still open correctly.
  return <Link href={site ? `${site}/browse/${k}` : `/browse/${k}`} openNewTab>{k}</Link>;
}

function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [loc, setLoc] = useState(null);
  const [tray, setTray] = useState({ label: 'Medicine', value: 'MED' });
  const [note, setNote] = useState('');
  const [conn, setConn] = useState(null);
  const [lastUse, setLastUse] = useState(Date.now());
  const [paused, setPaused] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await invoke('getDashboard', { siteUrl: await hostSiteUrl() }));
      setError(null);
    } catch (e) {
      setError(String(e.message || e));
    }
  }, []);

  // Refresh every 20 s while someone is using the page; pause after 10 idle minutes so a tab left
  // open does not keep reading storage all day.
  useEffect(() => {
    load();
    const t = setInterval(() => {
      if (Date.now() - lastUse > IDLE_PAUSE_MS) setPaused(true);
      else load();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load, lastUse]);

  const touch = () => {
    setLastUse(Date.now());
    if (paused) {
      setPaused(false);
      load();
    }
  };

  const run = async (name, payload, okText) => {
    touch();
    setBusy(true);
    setMsg(null);
    try {
      const r = await invoke(name, payload);
      if (r && r.ok === false) setMsg({ appearance: 'error', text: r.error });
      else if (okText) setMsg({ appearance: 'success', text: typeof okText === 'function' ? okText(r) : okText });
      await load();
      return r;
    } catch (e) {
      setMsg({ appearance: 'error', text: String(e.message || e) });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <SectionMessage appearance="error" title="Could not load Zovtra Ward Ops"><Text>{error}</Text></SectionMessage>;
  if (!data) return <Spinner label="Loading ward robot" />;

  const { config, status, state, trends, history, events, tasks, locations, limits } = data;
  const lastBody = trends.bodyTemp?.now;
  const chartData = [];
  history.forEach((s, i) => {
    if (i % 3 !== 0 && i !== history.length - 1) return; // thin to keep the chart readable
    const x = fmtTime(s.ts);
    if (s.bodyTemp !== null && s.bodyTemp !== undefined) chartData.push([x, s.bodyTemp, 'Patient °C']);
    if (s.bayTemp !== null && s.bayTemp !== undefined) chartData.push([x, s.bayTemp, 'Medicine bay °C']);
  });

  const statusAppearance = !status.online ? 'removed' : state?.estop ? 'removed' : /deliver|driving|corridor/i.test(status.label) ? 'inprogress' : 'success';

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Stack space="space.050">
          <Heading size="xlarge">{config.robotName}</Heading>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={config.mode === 'demo' ? 'new' : 'success'} isBold>{config.mode === 'demo' ? 'Demo robot' : 'Live robot'}</Lozenge>
            <Lozenge appearance={statusAppearance}>{status.label}</Lozenge>
            <Text size="small">
              {state?.location ? `Location: ${state.location}. ` : ''}
              {status.ageSec !== null ? `Updated ${status.ageSec} s ago.` : ''}
            </Text>
          </Inline>
        </Stack>
        <ButtonGroup>
          <Button onClick={() => run('shiftReport', {}, (r) => `Shift report saved to Jira as ${r.jira || 'an event'}.`)} isDisabled={busy}>Shift report</Button>
          <Button appearance="danger" onClick={() => run('stop', {}, 'Stop sent. Open deliveries were cancelled.')} isDisabled={busy}>Stop robot</Button>
        </ButtonGroup>
      </Inline>

      {!config.projectKey ? (
        <SectionMessage appearance="information" title="Connect this Jira project">
          <Stack space="space.100">
            <Text>Robot alerts, deliveries and shift reports become work items in one Jira project. Use this project?</Text>
            <Button appearance="primary" onClick={() => run('useThisProject', {}, 'This project now receives robot work items.')} isDisabled={busy}>Use this project</Button>
          </Stack>
        </SectionMessage>
      ) : null}

      {msg ? <SectionMessage appearance={msg.appearance}><Text>{msg.text}</Text></SectionMessage> : null}

      {tasks.filter((t) => t.status === 'arrived' && t.waitingTray && !(t.collected || []).includes(t.waitingTray)).map((t) => (
        <SectionMessage key={`wait-${t.id}`} appearance="information" title={`Robot waiting at ${t.location}`}>
          <Stack space="space.100">
            <Text>The {(trayName[t.waitingTray] || '').toLowerCase()} tray is open{t.tray === 'BOTH' ? (t.waitingTray === 'MED' ? ' (food comes next)' : ' (second of two trays)') : ''}. Confirm once the patient has taken it. If nobody confirms within 6 minutes the robot closes the tray and the work item stays open for follow-up.</Text>
            <Button appearance="primary" onClick={() => run('collected', { location: t.location }, (r) => r?.note || 'Collection confirmed.')} isDisabled={busy}>{`${trayName[t.waitingTray]} collected`}</Button>
          </Stack>
        </SectionMessage>
      ))}
      {paused && (
        <SectionMessage appearance="warning" title="Live refresh paused">
          <Stack space="space.100">
            <Text>No activity for 10 minutes, so the page stopped refreshing. The robot keeps working.</Text>
            <Button onClick={touch}>Resume live view</Button>
          </Stack>
        </SectionMessage>
      )}
      <Tabs id="ward-tabs" onChange={touch}>
        <TabList>
          <Tab>Ward</Tab>
          <Tab>Deliveries</Tab>
          <Tab>Activity</Tab>
          <Tab>Robot connection</Tab>
        </TabList>

        <TabPanel>
          <Stack space="space.300">
            <Inline space="space.200" shouldWrap>
              <Stat label="Patient temperature" trend={trends.bodyTemp} unit=" °C" alert={lastBody >= limits.feverC} />
              <Stat label="Medicine bay temperature" trend={trends.bayTemp} unit=" °C" alert={trends.bayTemp?.now > limits.bayTempMaxC} />
              <Stat label="Medicine bay humidity" trend={trends.bayHumidity} unit=" %" alert={trends.bayHumidity?.now > limits.bayHumidityMax} />
              <Stat label="Battery" trend={trends.battery} unit=" %" alert={trends.battery?.now < limits.batteryLowPct} />
            </Inline>
            <Box xcss={card}>
              {chartData.length ? (
                <LineChart data={chartData} xAccessor={0} yAccessor={1} colorAccessor={2} height={300} title="Temperatures" subtitle={`Last ${Math.round(history.length / 60 * 10) / 10} h. Fever limit ${limits.feverC} °C, medicine bay limit ${limits.bayTempMaxC} °C`} />
              ) : (
                <Text>No readings yet. In Live mode, start the robot bridge.</Text>
              )}
            </Box>
            <Text size="small">
              Alerts follow fixed limits: patient {limits.feverC} °C for {limits.feverSamples} readings, medicine bay above {limits.bayTempMaxC} °C or {limits.bayHumidityMax} % for {limits.bayBreachMinutes} min, battery under {limits.batteryLowPct} %. Each alert opens a Jira work item.
            </Text>
          </Stack>
        </TabPanel>

        <TabPanel>
          <Stack space="space.300">
            <Box xcss={card}>
              <Stack space="space.150">
                <Heading size="small">Send the robot</Heading>
                <Inline space="space.200" alignBlock="end" shouldWrap>
                  <Stack space="space.050">
                    <Label labelFor="loc">Destination</Label>
                    <Select inputId="loc" options={locations.map((l) => ({ label: l, value: l }))} value={loc} onChange={setLoc} placeholder="Choose a bed" />
                  </Stack>
                  <Stack space="space.050">
                    <Label labelFor="tray">Tray</Label>
                    <Select inputId="tray" options={[{ label: 'Medicine', value: 'MED' }, { label: 'Food', value: 'FOOD' }, { label: 'Medicine and food', value: 'BOTH' }]} value={tray} onChange={setTray} />
                  </Stack>
                  <Stack space="space.050">
                    <Label labelFor="note">Note (optional)</Label>
                    <Textfield id="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 2 tablets, after meal" />
                  </Stack>
                  <Button
                    appearance="primary"
                    isDisabled={busy || !loc}
                    onClick={async () => {
                      const r = await run('dispatch', { location: loc?.value, tray: tray?.value, note }, (x) => `Delivery queued${x.task?.jira ? ` as ${x.task.jira}` : ''}.`);
                      if (r?.ok) setNote('');
                    }}
                  >
                    Send
                  </Button>
                </Inline>
              </Stack>
            </Box>
            <DynamicTable
              caption="Deliveries"
              head={{ cells: [{ key: 'req', content: 'Request' }, { key: 'st', content: 'Status' }, { key: 'time', content: 'Requested' }, { key: 'src', content: 'From' }, { key: 'jira', content: 'Jira' }, { key: 'act', content: 'At the bed' }] }}
              rows={tasks.map((t) => ({
                key: t.id,
                cells: [
                  { key: 'req', content: <Text>{`${trayName[t.tray] || ''} to ${t.location}`}</Text> },
                  { key: 'st', content: <Lozenge appearance={taskLozenge[t.status] || 'default'}>{t.status}</Lozenge> },
                  { key: 'time', content: <Text>{fmtTime(t.created)}</Text> },
                  { key: 'src', content: <Text>{t.source === 'rovo' ? 'Rovo agent' : 'Dashboard'}</Text> },
                  { key: 'jira', content: <IssueLink k={t.issueKey} site={data.config.siteUrl} /> },
                  {
                    key: 'act',
                    content: t.status === 'arrived' && t.waitingTray && !(t.collected || []).includes(t.waitingTray)
                      ? <Button appearance="primary" onClick={() => run('collected', { location: t.location }, (r) => r?.note || 'Collection confirmed.')} isDisabled={busy}>{`${trayName[t.waitingTray]} collected`}</Button>
                      : <Text>{[(t.collected || []).length ? `Collected: ${(t.collected || []).map((x) => trayName[x].toLowerCase()).join(', ')}` : '', (t.notCollected || []).length ? `Not collected: ${t.notCollected.map((x) => trayName[x].toLowerCase()).join(', ')}` : ''].filter(Boolean).join('. ')}</Text>,
                  },
                ],
              }))}
              emptyView={<Text>No deliveries yet. Send one above or ask the Ward Robot agent in Rovo.</Text>}
              rowsPerPage={8}
            />
          </Stack>
        </TabPanel>

        <TabPanel>
          <DynamicTable
            caption="Robot activity"
            head={{ cells: [{ key: 'time', content: 'Time' }, { key: 'sev', content: 'Level' }, { key: 'what', content: 'What happened' }, { key: 'jira', content: 'Jira' }] }}
            rows={events.map((e) => ({
              key: e.id,
              cells: [
                { key: 'time', content: <Text>{fmtTime(e.ts)}</Text> },
                { key: 'sev', content: <Lozenge appearance={sevLozenge[e.severity] || 'default'}>{e.severity}</Lozenge> },
                { key: 'what', content: <Text>{e.title}</Text> },
                { key: 'jira', content: <IssueLink k={e.issueKey} site={data.config.siteUrl} /> },
              ],
            }))}
            emptyView={<Text>No activity yet.</Text>}
            rowsPerPage={10}
          />
        </TabPanel>

        <TabPanel>
          <Stack space="space.200">
            <Box xcss={card}>
              <Stack space="space.150">
                <Heading size="small">Mode</Heading>
                <Text>
                  <Strong>Demo</Strong> runs a simulated ward robot so anyone can try the app. <Strong>Live</Strong> listens to the real robot through the bridge script. Switching clears the readings and activity.
                </Text>
                <ButtonGroup>
                  <Button isSelected={config.mode === 'demo'} onClick={() => run('setMode', { mode: 'demo' }, 'Demo robot started.')} isDisabled={busy}>Demo</Button>
                  <Button isSelected={config.mode === 'live'} onClick={() => run('setMode', { mode: 'live' }, 'Live mode on. Start the bridge on the robot.')} isDisabled={busy}>Live</Button>
                </ButtonGroup>
              </Stack>
            </Box>
            <Box xcss={card}>
              <Stack space="space.150">
                <Heading size="small">Robot bridge settings</Heading>
                <Text>The robot sends readings to this address and collects deliveries from it. Keep the token private: anyone with it can send the robot work.</Text>
                {conn ? (
                  <Stack space="space.100">
                    <Text>ZOVTRA_URL</Text>
                    <Code>{conn.url}</Code>
                    <Text>ZOVTRA_TOKEN</Text>
                    <Code>{conn.token}</Code>
                    <Button onClick={async () => { const r = await run('rotateToken', {}, 'New token created. Update the robot.'); if (r?.token) setConn({ ...conn, token: r.token }); }} isDisabled={busy}>Create a new token</Button>
                  </Stack>
                ) : (
                  <Button onClick={async () => setConn(await run('getConnection', {}))} isDisabled={busy}>Show connection details</Button>
                )}
              </Stack>
            </Box>
            <Box xcss={card}>
              <Stack space="space.150">
                <Heading size="small">Medicine storage limit</Heading>
                <Text>Pick what your medicine labels say. Many medicines in hot climates are labelled "store below 30 °C". The humidity limit stays at {limits.bayHumidityMax} %.</Text>
                <ButtonGroup>
                  <Button isSelected={limits.bayTempMaxC === 25} onClick={() => run('setBayLimit', { bayTempMaxC: 25 }, 'Medicine bay limit set to 25 °C.')} isDisabled={busy}>Below 25 °C</Button>
                  <Button isSelected={limits.bayTempMaxC === 30} onClick={() => run('setBayLimit', { bayTempMaxC: 30 }, 'Medicine bay limit set to 30 °C.')} isDisabled={busy}>Below 30 °C</Button>
                </ButtonGroup>
              </Stack>
            </Box>
            <Text size="small">Jira project: {config.projectKey ? `${config.projectKey} (${config.issueTypeName || 'Task'} work items)` : 'not connected'}</Text>
          </Stack>
        </TabPanel>
      </Tabs>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

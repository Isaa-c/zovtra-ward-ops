"""Ward Agent checks with a fake ROS 2: plan validation, wait for collection, timeout, cancel, two trays.
Run: python3 test/robot/test_agent.py"""
import sys, json, threading, time
import os
HERE=os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE,'fakeros')); sys.path.insert(0, os.path.join(HERE,'..','..','robot'))
import ward_agent as w
w.load_env=lambda p: {'LLM_API_KEY':'x','LLM_BASE_URL':'http://x','LLM_MODEL':'m'}
w.WardAgent.reload_locations=lambda self: setattr(self,'locations',[{'name':'base','x':0,'y':0},{'name':'Bed2','x':1,'y':1}])
a=w.WardAgent()
a.navigate=lambda loc:(True,'')
good=[{'action':'navigate','location':'Bed2'},{'action':'tray','tray':'MED','state':'OPEN'},{'action':'collect','tray':'MED'},{'action':'tray','tray':'MED','state':'CLOSE'},{'action':'navigate','location':'base'}]
plan,why=a.validate(good); assert plan and why is None, why
bad=[{'action':'navigate','location':'Bed2'},{'action':'collect','tray':'MED'}]
plan2,why2=a.validate(bad); assert plan2 is None and 'not open' in why2, why2
bad3=[{'action':'navigate','location':'Bed2'},{'action':'tray','tray':'FOOD','state':'OPEN'},{'action':'collect','tray':'MED'}]
assert a.validate(bad3)[0] is None
# collect without tray name uses the open tray
p4,_=a.validate([{'action':'navigate','location':'Bed2'},{'action':'tray','tray':'FOOD','state':'OPEN'},{'action':'collect'}]); assert p4[2]=={'action':'collect','tray':'FOOD'}
print('validate ok')

def states(): return [json.loads(d)['state'] for t,d in a.published if t=='/arm/agent/reply']
def cmds(): return [d for t,d in a.published if t=='/arm/command']
w.CLOSE_WARNING_S=0.2
# 1) collected confirmed after 0.5 s
a.published=[]; a.busy=True; a.cancel_evt.clear(); a.collected_evt.clear()
threading.Timer(1.5, lambda: a.on_collected(w.String('MED'))).start()
t0=time.time(); a.run_plan(plan); dt=time.time()-t0
s=states(); assert 'waiting' in s and 'collected' in s and s[-1]=='done', s
assert cmds()==['TRAY MED OPEN','TRAY MED CLOSE'], cmds()
assert dt<5, dt
print('collected path ok', round(dt,1),'s', s)
# 2) timeout
w.COLLECT_TIMEOUT_S=1
a.published=[]; a.cancel_evt.clear(); a.collected_evt.clear()
a.run_plan(plan); s=states()
assert 'not_collected' in s and s[-1]=='done' and cmds()==['TRAY MED OPEN','TRAY MED CLOSE'], (s,cmds())
print('timeout path ok', s)
# 3) cancel while waiting -> trays closed, failed
w.COLLECT_TIMEOUT_S=30
a.published=[]; a.cancel_evt.clear(); a.collected_evt.clear()
threading.Timer(1.8, lambda: a.cancel_evt.set()).start()
a.run_plan(plan); s=states()
assert s[-1]=='failed' and 'TRAY MED CLOSE' in cmds() and 'TRAY FOOD CLOSE' in cmds(), (s,cmds())
print('cancel path ok', s)
# 4) spoken "taken" while busy sets collected; while idle does not
a.busy=True; a.collected_evt.clear(); a.waiting_tray='MED'; a.on_request(w.String('Taken')); assert a.collected_evt.is_set(); a.waiting_tray=None
print('spoken taken ok')
print('describe:', a.describe({'action':'collect','tray':'MED'}))

# 5) medicine and food: each tray confirmed on its own; a wrong-tray message is ignored
w.COLLECT_TIMEOUT_S=30
both=[{'action':'navigate','location':'Bed2'},{'action':'tray','tray':'MED','state':'OPEN'},{'action':'collect','tray':'MED'},{'action':'tray','tray':'MED','state':'CLOSE'},
      {'action':'tray','tray':'FOOD','state':'OPEN'},{'action':'collect','tray':'FOOD'},{'action':'tray','tray':'FOOD','state':'CLOSE'},{'action':'navigate','location':'base'}]
pb,why=a.validate(both); assert pb and len(pb)==8, why
a.published=[]; a.busy=True; a.cancel_evt.clear(); a.collected_evt.clear()
def confirm_when(tray):
    def go():
        while a.waiting_tray!=tray: time.sleep(0.05)
        a.on_collected(w.String('FOOD' if tray=='MED' else 'MED'))   # wrong tray: ignored
        time.sleep(0.3); assert not a.collected_evt.is_set(), 'wrong tray accepted'
        a.on_collected(w.String(tray))
    threading.Thread(target=go,daemon=True).start()
confirm_when('MED')
def later():
    while a.waiting_tray!='FOOD': time.sleep(0.05)
    confirm_when('FOOD')
threading.Thread(target=later,daemon=True).start()
t0=time.time(); a.run_plan(pb); dt=time.time()-t0
s5=states(); trays=[json.loads(d).get('tray') for t,d in a.published if t=='/arm/agent/reply' and json.loads(d)['state'] in ('waiting','collected')]
assert s5[-1]=='done' and trays==['MED','MED','FOOD','FOOD'], (s5,trays)
assert cmds()==['TRAY MED OPEN','TRAY MED CLOSE','TRAY FOOD OPEN','TRAY FOOD CLOSE'], cmds()
print('both trays ok', round(dt,1),'s', trays)

print('ALL AGENT CHECKS PASSED')

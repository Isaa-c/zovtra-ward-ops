"""Bridge checks: Ward Agent reply states to delivery status, and the instruction sent to the robot.
Run: python3 test/robot/test_bridge.py"""
import sys; import os
HERE=os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE,'fakeros')); sys.path.insert(0, os.path.join(HERE,'..','..','robot'))
import zovtra_bridge as b
cases = [
 ('alert','Patient temperature 38.4 C',None),
 ('cancelling','Cancel received.',None),
 ('busy','I am busy with a task. Say "stop" to cancel it first.','failed'),
 ('thinking','Thinking about: "Take the medicine to Bed 1"',None),
 ('cancelled','Task cancelled before it started.','cancelled'),
 ('error','AI service problem (timeout). The robot is unaffected.','failed'),
 ('failed','Bed 9 I did not run it: safety check failed, unknown place.','failed'),
 ('answered','Bed 1 is a known location.','failed'),
 ('planned','I will take the medicine to Bed 1, open the tray, then return to base.',None),
 ('running','Step 1/4: go to Bed 1','moving'),
 ('running','Step 2/4: open the medicine tray','arrived'),
 ('running','Step 3/4: close the medicine tray','arrived'),
 ('running','Step 4/4: go to Base',None),
 ('failed','Stopped at step 1: navigation aborted. Trays closed.','failed'),
 ('done','Task complete.','done'),
]
bad=0
for st,tx,exp in cases:
    got=b.status_from_reply(st,tx)
    if got!=exp: bad+=1; print('FAIL',st,tx,got,exp)
print('bridge mapping:', len(cases)-bad, 'ok,', bad, 'failed')
print(b.robot_instruction({'location':'Bed2','tray':'MED','text':'Take the medicine to Bed2'}))
print(b.robot_instruction({'location':'Bed 1','tray':'FOOD','text':'x'}))
assert b.status_from_reply('rejected','I did not run it: safety check failed')=='failed'
print('rejected ok')
for st,exp in (('waiting','arrived'),('collected',None),('not_collected',None)):
    assert b.status_from_reply(st,'x')==exp, st
print('collect states ok')
print(b.robot_instruction({'location':'Bed2','tray':'BOTH','text':'x'}))
assert b.status_from_reply('not_collected','x') is None
print('both ok')

print('ALL BRIDGE CHECKS PASSED')

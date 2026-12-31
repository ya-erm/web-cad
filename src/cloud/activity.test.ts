import {expect,it,vi} from 'vitest';
import {activityClock,guestId} from './activity';

it('starts at input, stops on blur, caps idle time and skips sleep',()=>{
  const send=vi.fn();
  const clock=activityClock(send);
  clock.tick(1000);
  expect(send).not.toHaveBeenCalled();
  clock.input(1020);
  clock.pause(1030);
  clock.input(1040);
  clock.tick(1105);
  clock.tick(1170);
  clock.input(1200);
  clock.tick(9000);
  expect(send.mock.calls.map(([range])=>range)).toEqual([{start:1020,end:1030},{start:1040,end:1100}]);
});
it('splits sustained work without overlap',()=>{
  const send=vi.fn();
  const clock=activityClock(send);
  for(let i=100;i<220;i+=10)clock.input(i);
  clock.pause(220);
  expect(send.mock.calls.map(([range])=>range)).toEqual([{start:100,end:160},{start:160,end:220}]);
});
it('retains a guest ID only within the same browser storage',()=>{
  const storage=new Map();
  const local={getItem:storage.get.bind(storage),setItem:storage.set.bind(storage)} as unknown as Storage;
  const first=guestId(local);
  expect(guestId(local)).toBe(first);
  storage.clear();
  expect(guestId(local)).not.toBe(first);
});

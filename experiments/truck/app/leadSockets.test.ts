import { expect, it } from 'vitest';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';
import { leadSockets } from './leadSockets';

const circle=Array.from({length:4},(_,i)=>{
  const p=(j:number):Vec3=>[Math.cos(j*Math.PI/2),Math.sin(j*Math.PI/2),.3];
  return {from:p(i),via:p(i+.5)};
});
const body:Prism={
  loops:[[[-5,-5,0],[5,-5,0],[5,5,0],[-5,5,0]].map(p=>({from:p as Vec3}))],
  sweep:[0,0,3], tolerance:.001, pocket:{floor:circle,sweep:[0,0,-.3],onEnd:false},
};
const pin=(x:number, h=.5):Prism=>({
  loops:[[[x,-.1,h],[x+.4,-.1,h],[x+.4,-.1,-1],[x+.5,-.1,-1.1],
    [x-.1,-.1,-1.1],[x,-.1,-1]].map(from=>({from:from as Vec3}))],
  sweep:[0,.2,0],tolerance:.001,
});
it('cuts two exact blind sockets without discarding the circular recess',()=>{
  const r=leadSockets(body,[pin(-3),pin(3)]);
  expect(r?.pocket).toBe(body.pocket);
  expect(r?.slots?.length).toBe(2);
  expect(r?.slots?.every(s=>s.floor.length===4&&s.floor.every(e=>!e.via&&e.from[2]===.5)&&s.sweep[2]===-.5)).toBe(true);
});
it('rejects the wrong footprint, overlapping cuts, and a tool through the whole body',()=>{
  expect(leadSockets(body,[pin(.8)])).toBeUndefined();
  expect(leadSockets(body,[pin(2),pin(2.2)])).toBeUndefined();
  expect(leadSockets(body,[pin(4.8)])).toBeUndefined();
  expect(leadSockets(body,[pin(3,3.5)])).toBeUndefined();
});

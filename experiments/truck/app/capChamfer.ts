import { v3 } from '../../../src/core/math';
import type { SelRef } from '../../../src/core/types';
import type { Prism } from './model';
import { rectangle } from './axialCut';

export function capChamfers(p: Prism, refs: SelRef[], distance:number): Prism | undefined {
  if (p.pads || p.pocket || p.slots || p.slab || p.csg) return;
  const ring=rectangle(p);
  if(!ring || p.bevel || !Number.isFinite(distance) || distance<=1e-7)return;
  const edges: {u:number; isEnd:boolean}[]=[];
  for(const r of refs){
    if(r.kind!=='edge' || r.sig.type!=='LINE' || !r.sig.dir) return;
    const matches:{u:number;isEnd:boolean}[]=[];
    for(const isEnd of [false,true])for(let i=0;i<4;i++){
      const a=ring[i].from,b=ring[(i+1)%4].from,d=v3.sub(b,a);
      const mid=v3.add(v3.lerp(a,b,0.5),isEnd?p.sweep:[0,0,0]);
      if(v3.dist(mid,r.sig.center)<1e-6&&Math.abs(v3.len(d)-r.sig.size)<1e-6&&
        Math.abs(v3.dot(v3.norm(d),r.sig.dir))>1-1e-7)matches.push({u:i,isEnd});
    }
    if(matches.length!==1 || edges.some(e=>e.u===matches[0].u&&e.isEnd===matches[0].isEnd))return;
    edges.push(matches[0]);
  }
  const ends=edges.filter(e=>e.isEnd).length, starts=edges.length-ends;
  const minEdge=Math.min(...ring.map((r,i)=>v3.dist(r.from,ring[(i+1)%4].from)));
  if((starts!==4&&starts!==0)||(ends!==4&&ends!==0)||!edges.length||2*distance>=minEdge-1e-7||
      distance*(Number(starts>0)+Number(ends>0))>=v3.len(p.sweep)-1e-7)return;
  return {...p,bevel:{distance,start:starts===4,end:ends===4}};
}

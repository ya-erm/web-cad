import { expect, test } from 'vitest';
import type { Feature } from '../../../src/core/types';
import { independentImports } from './independentImports';
import { demo, prepare } from './model';

test('isolates only complete import-only timelines, not bodies with later modifications', () => {
  const imp = (id: string, composite=true): Feature =>
    ({id,name:id,type:'import',params:{fileName:'sample.step',format:'step',data:'YWJj',composite}});
  const imports=[imp('one'),imp('two')];
  const doc=demo();
  const prepared=prepare(imports,doc.units);
  expect(independentImports(imports,prepared.commands)?.map(group=>group.map(x=>x.id))).toEqual([['one'],['two']]);
  expect(independentImports(imports,prepared.commands.slice(0,1))).toBeUndefined();
  const studio=doc.tabs[0];
  if(studio.type!=='partStudio')throw Error('Expected sample studio');
  expect(independentImports([...imports,...studio.features],prepared.commands)).toBeUndefined();
  const composite: Feature={id:'group',name:'Group',type:'compositePart',params:{
    parts:[{kind:'part',partId:'one.0'},{kind:'part',partId:'two.1'}],closed:true
  }};
  const mixed=[imp('one'),imp('two',false),imp('third'),composite];
  const preparedMixed=prepare(mixed,doc.units);
  expect(preparedMixed.issues).toEqual([]);
  expect(independentImports(mixed,preparedMixed.commands)?.map(group=>group.map(x=>x.id)))
    .toEqual([['third'],['one','two','group']]);
});

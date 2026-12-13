import { expect, test } from 'vitest';
import { directStepBodyOrder } from './stepBodyOrder';

test('stable ordinals require nonshared direct roots in the same order as their shells', () => {
  const data=`#1=PRODUCT_DEFINITION_SHAPE('a','',#30);
  #2=SHAPE_DEFINITION_REPRESENTATION(#1,#3);
  #3=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#4),#99);
  #4=MANIFOLD_SOLID_BREP('',#5);
  #5=CLOSED_SHELL('',(#60));
  #6=PRODUCT_DEFINITION_SHAPE('b','',#31);
  #7=SHAPE_DEFINITION_REPRESENTATION(#6,#8);
  #8=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#9),#99);
  #9=MANIFOLD_SOLID_BREP('',#10);
  #10=CLOSED_SHELL('',(#61));`;
  expect(directStepBodyOrder(data,2)).toBe(true);
  expect(directStepBodyOrder(data.replace('#6,#8','#6,#3'),2)).toBe(false);
  expect(directStepBodyOrder(data.replace('#4=MANIFOLD_SOLID_BREP(\'\',#5)','#4=MANIFOLD_SOLID_BREP(\'\',#10)'),2)).toBe(false);
  expect(directStepBodyOrder(data+"#11=(REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#12));",2)).toBe(false);
});

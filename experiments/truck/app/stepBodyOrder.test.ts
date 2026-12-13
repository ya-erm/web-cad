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

test('accepts bijective non-transforming product links and refuses uncertain order', () => {
  const data=`#1=PRODUCT_DEFINITION_SHAPE('a','',#30);
  #2=SHAPE_DEFINITION_REPRESENTATION(#1,#3);
  #3=SHAPE_REPRESENTATION('',(#4),#99);
  #4=AXIS2_PLACEMENT_3D('',#45,$,$);
  #5=SHAPE_REPRESENTATION_RELATIONSHIP('','',#3,#6);
  #6=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#7),#99);
  #7=MANIFOLD_SOLID_BREP('',#8);
  #8=CLOSED_SHELL('',(#60));
  #9=PRODUCT_DEFINITION_SHAPE('b','',#31);
  #10=SHAPE_DEFINITION_REPRESENTATION(#9,#11);
  #11=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#12),#99);
  #12=MANIFOLD_SOLID_BREP('',#13);
  #13=CLOSED_SHELL('',(#61));`;
  expect(directStepBodyOrder(data,2)).toBe(true);
  expect(directStepBodyOrder(data.replace("(#4),#99","(#4),#100"),2)).toBe(false);
  expect(directStepBodyOrder(data.replace("#1,#3","#1,#6"),2)).toBe(false);
  expect(directStepBodyOrder(data.replace("#9,#11","#9,#3"),2)).toBe(false);
  const mapped=data+"#14=MAPPED_ITEM('',#80,#81);";
  expect(directStepBodyOrder(mapped,2)).toBe(false);
  expect(directStepBodyOrder(mapped,2,true)).toBe(true);
});

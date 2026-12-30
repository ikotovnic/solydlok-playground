"""Run on SLU-6M-smooth.blend. Replace only the thread bands."""
import bpy, bmesh, math, pathlib
from math import pi, sin, cos, sqrt
root=pathlib.Path(bpy.data.filepath).parent
N=288
# A pitch of 1 mm, rounded crests and roots. Sample the same phases on each turn.
phases=sorted({sign*(k+d) for sign in (-1,1) for k in (.085,.415)
               for d in (-.032,-.024,-.016,-.008,0,.008,.016,.024,.032)} | {0,.5,-.25,.25})
P=len(phases)
def ramp(t):
 w=.032
 if t<=-w:return 0.,0.
 if t>=w:return t,1.
 u=(t+w)/(2*w)
 return w*u*u,u
def smooth(t):
 t=max(0,min(1,t))
 return t*t*(3-2*t),6*t*(1-t)
def replace(ob,nut):
 old=ob.data
 bands=[(27,191,6.75,13.6,1)] if nut else [(11,202,4.6,12.55,-1),(222,413,4.6,12.55,1)]
 verts=[];faces=[];normals=[];mapping={}
 for v in old.vertices:
  if any(a<v.index//N<b for a,b,*_ in bands):continue
  mapping[v.index]=len(verts);verts.append(tuple(v.co))
 cn=old.corner_normals
 for p in old.polygons:
  if any(a<=p.index//N<b for a,b,*_ in bands):continue
  faces.append(tuple(mapping[i] for i in p.vertices))
  normals.extend(tuple(cn[i].vector) for i in p.loop_indices)
 for start,end,lo,hi,side in bands:
  reverse=nut or side<0
  if reverse:start,end=end,start
  assert abs(abs(verts[mapping[start*N]][0]*1000+(13.5 if nut else 0))-lo)<.001
  low,high=-10000,10000
  columns=[];ns={}
  for j in range(N):
   a=2*pi*j/N;ca,sa=cos(a),sin(a)
   column={low:mapping[start*N+j],high:mapping[end*N+j]}
   for idx in column.values(): ns[idx]=(0,ca*(-1 if nut else 1),sa*(-1 if nut else 1))
   for k in range(3,16):
    for z,t in enumerate(phases):
     x=k+t+side*j/N+(.5 if side<0 else 0)
     if not lo+.0003<x<hi-.0003:continue
     r1,d1=ramp(abs(t)-.085);r2,d2=ramp(abs(t)-.415)
     h=.56*(1-(r1-r2)/.33)
     slope=-.56*(d1-d2)/.33*(1 if t>0 else -1)
     w1,w2=(.52,.50) if nut else (.55,.45)
     f,df=smooth((x-lo)/w1);g,dg=smooth((hi-x)/w2)
     amp=h-(.56 if nut else 0)
     r=(5.30 if nut else 4.64)+amp*f*g
     rx=side*(slope*f*g+amp*(df*g/w1-f*dg/w2))
     twist=side*slope*f*g/(2*pi*r)
     scale=(-1 if nut else 1)/sqrt(1+rx*rx+twist*twist)
     idx=len(verts);column[k*P+z]=idx
     verts.append(((side*x-(13.5 if nut else 0))*.001,r*ca*.001,r*sa*.001))
     ns[idx]=(-rx*scale,(ca-twist*sa)*scale,(sa+twist*ca)*scale)
   columns.append(column)
  for j,A in enumerate(columns):
   B=columns[(j+1)%N]
   if j==N-1:B={k if k in (low,high) else k-side*P:v for k,v in B.items()}
   keys=sorted(A.keys()|B.keys())
   def vertex(c,k):
    if k in c:return c[k]
    return c[low if k<(lo+hi)*P/2 else high]
   for u,v in zip(keys,keys[1:]):
    face=list(dict.fromkeys([vertex(A,u),vertex(B,u),vertex(B,v),vertex(A,v)]))
    if reverse:face.reverse()
    assert len(face)>=3
    faces.append(face);normals.extend(ns[i] for i in face)
 m=bpy.data.meshes.new(old.name+' | Helix')
 m.from_pydata(verts,[],faces);m.update()
 assert not m.validate()
 bm=bmesh.new();bm.from_mesh(m)
 assert all(e.is_manifold and e.is_contiguous for e in bm.edges)
 assert bm.calc_volume(signed=True)>0
 bm.free()
 for mat in old.materials:m.materials.append(mat)
 m.polygons.foreach_set('use_smooth',[True]*len(faces))
 m.set_sharp_from_angle(angle=math.radians(39))
 m.normals_split_custom_set(normals);m.update()
 ob.data=m
 print(ob.name,len(verts),'closed')
for ob in bpy.context.scene.objects:
 if ob.type=='MESH' and ('SLN' in ob.name or 'Body' in ob.name):replace(ob,'SLN' in ob.name)
bpy.ops.wm.save_as_mainfile(filepath=str(root/'SLU-6M-helix.blend'),compress=True)

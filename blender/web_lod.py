"""Run on SLU-6M-helix.blend with -- desktop or -- mobile. Retain scene animation."""
import bpy, bmesh, math, pathlib
from math import pi, sin, cos, sqrt
root=pathlib.Path(bpy.data.filepath).parent
import sys
lod=sys.argv[-1]
assert lod in ('desktop','mobile')
source=bpy.data.libraries
with source.load(str(root/'SLU-6M-smooth.blend')) as (src,dst):
 dst.objects=[n for n in src.objects if '6M' in n]
base={o.name.split('.')[0]:o.data for o in dst.objects}
# Keep the tangent points on either side of each hex corner.
step=6 if lod=="desktop" else 12
samples=sorted(set(range(0,288,step))|{j+d for j in range(24,288,48) for d in (-1,1)})
N=len(samples)
offsets=(-.032,0,.032) if lod=='desktop' else (-.032,.032)
phases=sorted(sign*(k+d) for sign in (-1,1) for k in (.085,.415) for d in offsets)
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
# Use the three retained columns per wrench corner as a two-segment fillet.
# Surface normals run continuously from one flat to the next.
NUT_RADIUS=0.52  # mm, presentation model
def nut_corner(col):
 delta=col%48-24
 if abs(delta)>1:return None
 theta=(col-delta)*2*pi/288
 phi=theta+delta*pi/6
 centre=(7-NUT_RADIUS)/cos(pi/6)
 y=centre*cos(theta)+NUT_RADIUS*cos(phi)
 z=centre*sin(theta)+NUT_RADIUS*sin(phi)
 return y,z,(0.,cos(phi),sin(phi))

# Reuse rows 3..5 and 6..8 as tangent / arc midpoint / tangent.
# Each column follows the intersection of the nut flat and turned cone.
EDGE_RADIUS=.18
LIP_RADIUS=.10
def nut_surface(row,col):
 a=col*2*pi/288
 def turned(x,r,angle):
  return ((x*.001,r*cos(a)*.001,r*sin(a)*.001),
          (sin(angle),cos(angle)*cos(a),cos(angle)*sin(a)))
 if row==2:return turned(-6.84+.54*(6.88-6.986),6.88,-math.atan2(1,.54))
 if 3<=row<=8:
  corner=nut_corner(col)
  if corner:
   y,z,flat=corner
  else:
   phi=round(col/48)*pi/3
   flat=(0,cos(phi),sin(phi))
   radius=7/cos(a-phi)
   y,z=radius*cos(a),radius*sin(a)
  r=math.hypot(y,z)
  side=-1 if row<=5 else 1
  k=.54 if side<0 else .59
  angle=math.atan2(1,k)
  t=(5-row)/2 if side<0 else (row-6)/2
  x0=(-6.84 if side<0 else 4.23)-side*k*(r-6.986)
  x=x0+side*EDGE_RADIUS*(sin(angle*t)-math.tan(angle/2))
  inset=EDGE_RADIUS*(1-cos(angle*t))
  radial=(0,y/r,z/r)
  cone=(side*sin(angle),radial[1]*cos(angle),radial[2]*cos(angle))
  n=[(1-t)*f+t*c for f,c in zip(flat,cone)]
  length=math.hypot(*n)
  return ((x*.001,(y-inset*radial[1])*.001,(z-inset*radial[2])*.001),
          tuple(v/length for v in n))
 if row==9:return turned(4.23+.59*(6.986-6.58),6.58,math.atan2(1,.59))
 if row==10:return turned(4.54,6.49,.55)
 if row==11:return turned(4.64,6.45,0)
 if 12<=row<=15:
  angle=(row-12)*pi/6
  return turned(7-LIP_RADIUS+LIP_RADIUS*sin(angle),
                6.45-LIP_RADIUS+LIP_RADIUS*cos(angle),angle)

def replace(ob,nut):
 old=base[ob.name]
 bands=[(27,191,6.75,13.6,1)] if nut else [(11,202,4.6,12.55,-1),(222,413,4.6,12.55,1)]
 if "SLF" in ob.name:bands=[]
 verts=[];faces=[];normals=[];mapping={}
 for i in range(len(old.vertices)//288):
  if any(a<i<b for a,b,*_ in bands):continue
  for j,col in enumerate(samples):
   mapping[i*N+j]=len(verts)
   point=tuple(old.vertices[i*288+col].co)
   if nut and 2<=i<=15:point=nut_surface(i,col)[0]
   verts.append(point)
 cn=old.corner_normals
 for i in range(len(old.vertices)//288):
  if any(a<=i<b for a,b,*_ in bands):continue
  k=(i+1)%(len(old.vertices)//288)
  for j,col in enumerate(samples):
   l=(j+1)%N
   faces.append((mapping[i*N+j],mapping[i*N+l],mapping[k*N+l],mapping[k*N+j]))
   left=(i*288+col)*4
   right=(i*288+(samples[l]-1)%288)*4
   for h,row,c in zip((left,right+1,right+2,left+3),(i,i,k,k),(col,samples[l],samples[l],col)):
    n=tuple(cn[h].vector)
    if nut and 2<=row<=15:n=nut_surface(row,c)[1]
    normals.append(n)
 for start,end,lo,hi,side in bands:
  reverse=nut or side<0
  if reverse:start,end=end,start
  assert abs(abs(verts[mapping[start*N]][0]*1000+(13.5 if nut else 0))-lo)<.001
  low,high=-10000,10000
  columns=[];ns={}
  for j in range(N):
   a=2*pi*samples[j]/288;ca,sa=cos(a),sin(a)
   column={low:mapping[start*N+j],high:mapping[end*N+j]}
   for idx in column.values(): ns[idx]=(0,ca*(-1 if nut else 1),sa*(-1 if nut else 1))
   for k in range(3,16):
    for z,t in enumerate(phases):
     x=k+t+side*samples[j]/288+(.5 if side<0 else 0)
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
 for mat in ob.data.materials:m.materials.append(mat)
 m.polygons.foreach_set('use_smooth',[True]*len(faces))
 m.set_sharp_from_angle(angle=math.radians(39))
 m.normals_split_custom_set(normals);m.update()
 ob.data=m
 print(ob.name,len(verts),'closed')

scene=bpy.context.scene
scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
objects=[ob for ob in scene.objects if ob.type=='MESH']
assert len(objects)==7
for ob in objects:
 if not ob.name.startswith('L |'):replace(ob,'SLN' in ob.name)
for ob in objects:
 if ob.name.startswith('L |'):ob.data=scene.objects['R'+ob.name[1:]].data
 ob.select_set(True)
 for mat in ob.data.materials:mat.use_backface_culling=True
dest=root.parent/'assets'/'models'/('SLU-6M-'+lod+'.glb')
bpy.ops.export_scene.gltf(filepath=str(dest),use_selection=True,export_animation_mode='SCENE',
 export_anim_scene_split_object=False,export_frame_range=True,export_yup=True,export_apply=False)
print('Triangles',sum(len(o.data.loop_triangles) for o in objects),dest.stat().st_size)

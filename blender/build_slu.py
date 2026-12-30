"""Run with Blender --background --factory-startup --python build_slu.py. Uses a fresh scene."""
import bpy as b, math, os, sys
from math import pi,cos,sin,sqrt
from mathutils import Vector
from pathlib import Path
D=Path(__file__).resolve().parent
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.unit_settings.system='METRIC'
s.unit_settings.length_unit='MILLIMETERS'
s.render.fps=30
s.frame_end=150
s.render.engine='CYCLES'
s.cycles.samples=12
s.cycles.use_denoising=True
s.render.resolution_x=1600;s.render.resolution_y=900;s.render.resolution_percentage=100
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
world=b.data.worlds.new('Graphite studio');s.world=world;world.use_nodes=True
world.node_tree.nodes.get('Background').inputs[0].default_value=(.012,.016,.022,1)
def collection(name):
 c=b.data.collections.new(name);s.collection.children.link(c);return c
parts=collection('SLU 6M | 7 components')
studio=collection('Studio')
def steel(name,color,rough):
 m=b.data.materials.new(name);m.use_nodes=True;m.diffuse_color=(*color,1)
 p=m.node_tree.nodes.get('Principled BSDF')
 p.inputs['Base Color'].default_value=m.diffuse_color
 p.inputs['Metallic'].default_value=.96;p.inputs['Roughness'].default_value=rough
 return m
mat=steel('Machined stainless',(.61,.64,.67),.235)
ring=steel('Polished ferrules',(.68,.67,.64),.19)
web='--web' in sys.argv
N=72 if web else 288
pitch=1.0 # illustrative only
def lim(x):return max(0,min(1,x))
def thread(x,a):
 t=abs(((x/pitch-a/(2*pi)+.5)%1)-.5)
 return .56*lim((.415-t)/.33)
def radius(x,r,typ,a):
 if typ=='h':
  # filleted across-flats 14 mm
  u=abs((a+pi/6)%(pi/3)-pi/6)
  k=.24;h=(7-k)/cos(pi/6);v=pi/6-u
  return min(r, h*cos(v)+sqrt(max(0,k*k-(h*sin(v))**2)) if h*sin(v)<k else 7/cos(u))
 if typ=='m':return 4.64+thread(abs(x),a if x>0 else pi-a)*lim(min((abs(x)-4.6)/.55,(12.55-abs(x))/.45))
 if typ=='f':return 5.30-(.56-thread(x,a))*lim(min((x-6.75)/.52,(13.6-x)/.5))
 return r
def series(start,end,typ):
 n=round((end-start)*(12 if web else 24))
 return [(start+(end-start)*i/n,0,typ) for i in range(n+1)]
def make(name,profile,origin=0,side=1,metal=mat):
 vs=[];fs=[]
 for row in profile:
  x,r=row[:2];kind=row[2] if len(row)>2 else ''
  for j in range(N):
   a=2*pi*j/N;rad=radius(x,r,kind,a)
   vs.append(((x-origin)*.001,rad*cos(a)*.001,rad*sin(a)*.001))
 for i in range(len(profile)):
  k=(i+1)%len(profile)
  for j in range(N):
   l=(j+1)%N;fs.append((i*N+j,i*N+l,k*N+l,k*N+j))
 me=b.data.meshes.new(name);me.from_pydata(vs,[],fs);me.update()
 assert not me.validate()
 ob=b.data.objects.new(name,me);parts.objects.link(ob);me.materials.append(metal)
 me.polygons.foreach_set('use_smooth',[True]*len(fs))
 # Preserve crisp transitions on turned shoulders
 me.set_sharp_from_angle(angle=math.radians(44))
 ob.location.x=side*origin*.001
 ob.rotation_mode='QUATERNION'
 if side<0:ob.rotation_quaternion=(0,0,0,1)
 return ob
outer=[(0,8.2,'h'),(2.55,8.2,'h'),(2.62,8.03,'h'),(2.98,6.98,'h'),(3.03,6.85),(3.04,6.73),(3.04,4.83),(3.07,4.72),(3.16,4.65),(3.3,4.64)]+series(4.6,12.55,'m')+[(12.66,4.58),(12.7,4.49),(12.7,3.92),(12.67,3.84),(12.6,3.79),(10.02,3.08),(9.85,3.035),(5.27,3.035),(5.2,2.965),(5.2,2.46),(5.14,2.4),(0,2.4)]
body=make('SLU 6M | Body',[(-x,*p) for x,*p in outer[-2:0:-1]]+outer)
nut=[(6.5,6.64),(6.52,6.77),(6.6,6.92),(6.66,7,'h'),(7.22,8.03,'h'),(7.3,8.2,'h'),(17.04,8.2,'h'),(17.12,8.03,'h'),(17.73,7,'h'),(17.98,6.58),(18.04,6.49),(18.14,6.45),(20.22,6.45),(20.36,6.41),(20.46,6.31),(20.5,6.17),(20.5,3.36),(20.46,3.26),(20.28,3.08),(20.2,3.05),(18.37,3.05),(18.29,3.12),(18,3.83),(17.94,4.42),(17.86,4.53),(14.13,4.53),(13.75,5.22)]+series(6.75,13.6,'f')[::-1]+[(6.53,5.52),(6.5,5.6)]
front=[(10.32,3.09),(10.45,3.14),(12.7,3.75),(15.1,4.35),(15.2,4.33),(15.24,4.27),(15.24,3.56),(14.75,3.065),(14.68,3.03),(10.38,3.03)]
rear=[(14.98,3.12),(15.32,3.44),(15.47,3.53),(15.61,3.54),(15.94,3.38),(16.13,3.34),(16.36,3.36),(17.43,3.94),(17.61,3.98),(17.85,3.96),(17.91,3.87),(18.13,3.16),(18.08,3.035),(15.05,3.035)]
from mathutils import Quaternion
for side,label in [(1,'R'),(-1,'L')]:
 for key,prof,origin,travel,delay in [('SLN',nut,13.5,39,0),('SLFB',rear,16.5,21,66),('SLFF',front,12.8,10,83)]:
  o=make(label+' | '+key+' 6M',prof,origin,side,mat if key=='SLN' else ring)
  q=o.rotation_quaternion.copy()
  for frame in range(1,151):
   if key=='SLN':
    d=min(1,max(0,(frame-10)/60))*6.5
    angle=d*2*pi/pitch
    r=Quaternion((cos(angle/2),sin(angle/2),0,0))
    o.rotation_quaternion=q@r
    o.keyframe_insert('rotation_quaternion',frame=frame)
    u=lim((frame-70)/65);dist=d+(travel-6.5)*u*u*(3-2*u)
   else:
    u=lim((frame-delay)/48);dist=travel*u*u*(3-2*u)
   o.location.x=side*(origin+dist)*.001;o.keyframe_insert('location',frame=frame)
for fr,n in [(1,'Assembled'),(10,'Unscrew'),(70,'Release'),(135,'Exploded')]:s.timeline_markers.new(n,frame=fr)
def point(o,location):
 o.location=Vector(location)*.001;o.rotation_euler=(-o.location).to_track_quat('-Z','Y').to_euler()
def light(name,pos,power,w,h,col=(1,1,1)):
 l=b.data.lights.new(name,'AREA');l.shape='RECTANGLE';l.size=w*.001;l.size_y=h*.001;l.energy=power;l.color=col
 o=b.data.objects.new(name,l);studio.objects.link(o);point(o,pos)
light('Key',(-15,-25,48),.064,135,32)
light('Edge',(10,25,18),.055,120,9,(.8,.88,1))
light('Strip',(0,-40,-19),.021,120,6)
light('End',(-65,0,8),.045,22,55)
light('Right',(65,-15,8),.05,18,42)
light('Warm red',(8,12,-25),.025,95,5,(1,.045,.022))
cam=b.data.cameras.new('Macro');o=b.data.objects.new('Macro',cam);studio.objects.link(o);s.camera=o
cam.clip_start=.0001;cam.clip_end=5;cam.lens=68
for frame,pos in [(1,(-71,-65,34)),(10,(-71,-65,34)),(75,(-46,-144,46)),(135,(-45,-242,58))]:
 point(o,pos);o.keyframe_insert('location',frame=frame);o.keyframe_insert('rotation_euler',frame=frame)
target=b.data.objects.new('Focus',None);studio.objects.link(target);target.empty_display_size=.002
track=o.constraints.new('TRACK_TO');track.target=target;track.track_axis='TRACK_NEGATIVE_Z';track.up_axis='UP_Y'
for fr,lens in [(1,68),(10,68),(28,56),(68,64),(135,68)]:
 cam.lens=lens;cam.keyframe_insert('lens',frame=fr)
for a in b.context.screen.areas:
 if a.type=='VIEW_3D':
  v=a.spaces.active;v.clip_start=.0001;v.region_3d.view_distance=.08;v.region_3d.view_rotation=o.rotation_euler.to_quaternion();v.overlay.show_floor=False;v.overlay.show_extras=False
s.frame_set(1)
for o in parts.objects:o.select_set(True)
b.context.view_layer.objects.active=body
s.render.filepath='//frames/SLU_'
s.render.image_settings.file_format='PNG'
s.render.film_transparent=False
s.render.fps=30
s['Reference']='SolydLok catalogue pp. 4, 31. SLU 6M. Visual model only. Thread pitch 1 mm assumed.'
s.render.use_file_extension=True
if web:
 b.ops.export_scene.gltf(filepath=str(D.parent/'assets/models/SLU-6M.glb'),use_selection=True,export_animation_mode='SCENE',export_anim_scene_split_object=False,export_frame_range=True,export_yup=True)
 sys.exit(0)
b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=str(D/'SLU-6M.blend'),compress=True)
for frame in [1,145]:
 s.frame_set(frame);s.render.filepath=str(D/f'SLU-{frame}.png');b.ops.render.render(write_still=True)

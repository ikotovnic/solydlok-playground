"""Run on the existing SLU scene. Write a separate blend, retaining animation and materials."""
import bpy, numpy as np, math, pathlib, sys
s=bpy.context.scene
root=pathlib.Path(bpy.data.filepath).parent
def array(seq,field,n,dtype=np.float32):
 a=np.empty(len(seq)*n,dtype=dtype)
 seq.foreach_get(field,a)
 return a.reshape(-1,n)
def fix(m):
 v=array(m.vertices,'co',3).astype(float)*1000
 # Follow the intersection curve of a turned chamfer and the hex stock.
 cuts=[]
 if len(v)==55872: cuts=[(3,4,.54),(8,7,-.59)]
 if len(v)==122688: cuts=[(209,210,.33),(215,214,-.33)]
 rows=v.reshape(-1,288,3)
 for start,stop,dx in cuts:
  a,b=rows[start],rows[stop]
  if len(v)==55872:a[:,1:]*=.998
  b[:,0]=a[:,0]+dx*(np.linalg.norm(b[:,1:],axis=1)-np.linalg.norm(a[:,1:],axis=1))
 if cuts:
  m.vertices.foreach_set('co',np.ascontiguousarray(v*.001,dtype=np.float32).ravel())
  m.update()
 ids=array(m.loops,'vertex_index',1,np.int32).ravel()
 assert len(ids)==4*len(m.polygons)
 m.polygons.foreach_set('use_smooth',np.ones(len(m.polygons),dtype=bool))
 m.set_sharp_from_angle(angle=math.radians(39))
 m.update()
 n=array(m.corner_normals,'vector',3).reshape(-1,4,3)
 p=v[ids].reshape(-1,4,3)
 faces=array(m.polygons,'normal',3)
 # Exact normals on annular end faces and the six wrench flats.
 end=np.ptp(p[:,:,0],axis=1)<1e-5
 n[end]=np.array([1,0,0])*np.sign(faces[end,0,None,None])
 flat=np.zeros(len(p),bool)
 for angle in np.arange(6)*math.pi/3:
  axis=np.array([0,math.cos(angle),math.sin(angle)])
  mask=np.max(abs(p@axis-7),axis=1)<.00001
  n[mask]=axis
  flat |= mask
 # On turned profiles retain the axial slope, but align the radial component
 # to the true azimuth, removing facets from circular highlight bands.
 radius=np.linalg.norm(p[:,:,1:],axis=2)
 turned=(abs(radius[:,0]-radius[:,1])<1e-5)&(abs(radius[:,2]-radius[:,3])<1e-5)&~end&~flat
 radial=p[:,:,1:]/radius[:,:,None]
 signed=np.sum(radial*n[:,:,1:],axis=2)
 straight=turned&(abs(radius[:,0]-radius[:,3])<1e-5)
 n[straight,:,0]=0
 signed[straight]=np.sign(signed[straight])
 n[turned,:,1:]=radial[turned]*signed[turned,:,None]
 for start,stop,dx in cuts:
  band=slice(min(start,stop)*288,(min(start,stop)+1)*288)
  n[band,:,0]=-1/dx
  n[band,:,1:]=radial[band]
 n/=np.maximum(1e-10,np.linalg.norm(n,axis=2,keepdims=True))
 assert np.isfinite(n).all()
 m.normals_split_custom_set(n.reshape(-1,3).tolist())
 m.update()
 print(m.name,'flats',sum(flat),'cylinders',sum(straight))
for o in s.objects:
 if o.type=='MESH':fix(o.data)
dst=root/'SLU-6M-smooth.blend'
assert pathlib.Path(bpy.data.filepath)!=dst
bpy.ops.wm.save_as_mainfile(filepath=str(dst),compress=True)

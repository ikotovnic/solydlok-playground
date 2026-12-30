'use strict';

// The two local SLU files use tightly packed, indexed primitives and no textures.
// Read their static geometry only. Motion is computed in millimetres below.
function assembly(buffer) {
  const view = new DataView(buffer);
  const length = view.getUint32(12,true);
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,length)));
  function read(id) {
    const a = gltf.accessors[id], v = gltf.bufferViews[a.bufferView];
    const Type = {5126:Float32Array,5123:Uint16Array,5125:Uint32Array}[a.componentType];
    const offset = 28 + length + (v.byteOffset || 0) + (a.byteOffset || 0);
    return new Type(buffer,offset,a.count*(a.type==='VEC3'?3:1));
  }
  const materials = gltf.materials.map(m => m.pbrMetallicRoughness);
  const meshes = gltf.meshes.map(({primitives:[p]}) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(read(p.attributes.POSITION),3));
    geometry.setAttribute('normal',new THREE.BufferAttribute(read(p.attributes.NORMAL),3));
    geometry.setIndex(new THREE.BufferAttribute(read(p.indices),1));
    geometry.scale(1000,1000,1000);
    return {geometry, finish:materials[p.material]};
  });
  const group = new THREE.Group();
  for (const node of gltf.nodes) {
    const {geometry,finish:properties} = meshes[node.mesh];
    const phase=(group.children.length*.61803398875)%1;
    const part=new THREE.Mesh(geometry,steel(properties,phase));
    part.name = node.name;
    if (node.rotation) part.quaternion.fromArray(node.rotation);
    const x = (node.translation?.[0] || 0)*1000;
    part.userData = {x, side:Math.sign(x), rest:part.quaternion.clone()};
    group.add(part);
  }
  return group;
}

// SLU-6M-helix.blend. Model, camera and emitters share the same millimetre scale.
// Rectangles point at the origin. Local X is horizontal in Blender's XY plane.
// Dimensions include the object scale of the two broad strip lights.
const defaults = [
  // Blender XYZ, width, height, watts, linear RGB
  [-15,-25, 48, 135, 32,        .064, 1,1,1],
  [ 10, 25, 18, 120,  9,        .015, .8,.88,1],
  [  0,-40,-19, 120,  6*5.899,  .011, 1,1,1],
  [-65,  0,  8,  22, 55,        .025, 1,1,1],
  [ 65,-15,  8,  18, 42,        .025, 1,1,1],
  [  8, 12,-25,  95,  5*8.344,  .010, 1,1,1],
  // Thin warm reflection from the concept, independent of the six studio panels.
  [  6, 13,-27, 100,  1.45,     .003, 1,.021,.009]
].map(([x,y,z,width,height,power,r,g,b],i)=>({
  name:['Key','Edge','Strip','End','Right','Warm red','Red accent'][i],
  x,y,z,width,height,power,enabled:true,
  color:'#'+new THREE.Color(r,g,b).getHexString(),
  yaw:0,tilt:0,roll:0
}));
const lights=defaults.map(light=>({...light}));
const panels=lights.map(light=>makePanel(light));
function makePanel({x,y,z,width,height,power,color,enabled,yaw,tilt,roll}){
  const center=new THREE.Vector3(x,z,-y);
  const normal=center.clone().normalize();
  if(!normal.lengthSq())normal.set(0,0,1);
  const u=new THREE.Vector3(-y,0,-x).normalize();
  if(!u.lengthSq())u.set(1,0,0);
  const v=normal.clone().cross(u);
  const rad=THREE.MathUtils.degToRad;
  normal.applyAxisAngle(v,rad(yaw));
  u.applyAxisAngle(v,rad(yaw));
  normal.applyAxisAngle(u,rad(tilt));
  v.applyAxisAngle(u,rad(tilt));
  u.applyAxisAngle(normal,rad(roll));
  v.applyAxisAngle(normal,rad(roll));
  const watts=enabled?power:0;
  const rgb=new THREE.Color(color);
  return {center,normal,u,v,halfSize:new THREE.Vector2(width/2,height/2),
    radiance:new THREE.Vector3(rgb.r,rgb.g,rgb.b).multiplyScalar(watts*1e6/(Math.PI*width*height))};
}
// One periodic, linear-data texture shared by all seven parts.
// R: brushed finish, G: transverse slope, B: fine grain, A: roughness variation.
function machiningMap(){
  const size=512, mask=size-1;
  const bytes=new Uint8Array(size*size*4);
  let seed=61733;
  function noise(){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/2147483648-1;
  }
  function band(columns,rows){
    const grid=Float32Array.from({length:columns*rows},noise);
    return (x,y)=>{
      const a=x*columns/size,b=(y&mask)*rows/size;
      const left=Math.floor(a),top=Math.floor(b);
      const dx=a-left,dy=b-top;
      const line=j=>grid[j*columns+left]*(1-dx)+grid[j*columns+(left+1)%columns]*dx;
      return line(top)*(1-dy)+line((top+1)%rows)*dy;
    };
  }
  const streak=band(9,512),scratch=band(55,512);
  const satin=band(12,108),mottle=band(48,48);
  // Sparse, tapered burnishing marks with a shallow centre and raised edges.
  const marks=new Float32Array(size*size);
  for(let i=0;i<960;i++){
    const x0=Math.floor((noise()+1)*256),y0=(noise()+1)*256;
    const length=8+Math.floor(82*Math.pow((noise()+1)*.5,2));
    const tilt=noise()*.024;
    const depth=.12+.57*Math.pow((noise()+1)*.5,3);
    for(let j=0;j<length;j++){
      const y=y0+tilt*j, row=Math.floor(y), x=(x0+j)&mask;
      const fade=Math.sin(Math.PI*j/length)*depth;
      marks[(row&mask)*size+x]-=fade*(1-y+row);
      marks[((row+1)&mask)*size+x]-=fade*(y-row);
    }
  }
  const height=(x,y)=>.48*streak(x,y)+.28*scratch(x,y)+marks[(y&mask)*size+x];
  const pack=v=>Math.round(127.5*(1+Math.min(1,Math.max(-1,v))));
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=4*(y*size+x);
    const h=height(x,y),s=satin(x,y);
    bytes[i]=pack(.82*h+.18*s);
    bytes[i+1]=pack(.9*(height(x,y+1)-height(x,y-1)));
    bytes[i+2]=pack(noise());
    bytes[i+3]=pack(.38*s+.22*mottle(x,y)+.4*h);
  }
  const map=new THREE.DataTexture(bytes,size,size,THREE.RGBAFormat);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.generateMipmaps=true;
  map.anisotropy=4;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.magFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  return map;
}
const finish=machiningMap();

const nutCenter = {value:13.5};
function steel(p,phase) {
  return new THREE.ShaderMaterial({
    uniforms:{
      panels:{value:panels}, nutCenter, phase:{value:phase}, finish:{value:finish},
      tint:{value:new THREE.Color().fromArray(p.baseColorFactor)},
      rough:{value:p.roughnessFactor}, metallic:{value:p.metallicFactor}
    },
    vertexShader:`
      varying vec3 pos, norm, localPos;
      void main(){
        localPos = position;
        pos = (modelMatrix * vec4(position,1.)).xyz;
        norm = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * vec4(pos,1.);
      }`,
    fragmentShader:studioShader+`
      void main(){
        vec3 N,T;
        float micro,shadow;
        vec3 color=shadeSteel(N,T,micro,shadow);
        color=.18*pow(max(color/.18,vec3(.0)),vec3(1.15));
        #ifdef SLU_THREAD
          color=coatThread(color,localPos);
        #endif
        gl_FragColor=vec4(color,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
}

const studioShader=contactShader+threadShader+`
      uniform bool texturedSteel;
      uniform vec3 steelTint;
      uniform vec4 surfaceParams; // size in mm, relief, contrast, matte
      uniform vec2 turnParams; // polish, machining marks
      uniform float surfaceGain, scratchGain, roughScale, stretch, baseline;
      struct Panel {
        vec3 center, normal, u, v;
        vec2 halfSize;
        vec3 radiance;
      };
      uniform Panel panels[7];
      uniform sampler2D finish;
      uniform vec3 tint;
      uniform float rough, metallic, nutCenter, phase;
      varying vec3 pos, norm, localPos;

      // Angular coverage of the reflected softbox, filtered by the GGX lobe.
      float coverage(float axis, float depth, float extent, float rayU, float rayZ, float blur) {
        vec2 edge = axis + vec2(-extent,extent);
        vec2 delta = (edge*rayZ-depth*rayU) * inversesqrt(edge*edge+depth*depth+1e-8);
        vec2 cdf = delta * inversesqrt(delta*delta+blur*blur);
        return max(0.,.5*(cdf.y-cdf.x));
      }
      // Planes, cylinders and end faces have independent tool paths.
      // Blend the samples, not their coordinates, across bevels.
      vec4 grainAt(float angle, float radius, float face, float flats){
        vec2 offset=vec2(phase,phase*.37);
        vec2 axial=vec2(localPos.x/15.,angle*3.)+offset;
        vec2 cylinder=vec2(angle*2.,localPos.x/10.)+offset;
        vec2 disk=vec2(angle,radius/7.)+offset;
        vec4 brushed=texture2D(finish,axial)*.65
                    +texture2D(finish,axial*vec2(2.31,5./3.)+vec2(.41,.23))*.35;
        vec4 turning=mix(texture2D(finish,cylinder),texture2D(finish,disk),face);
        return mix(turning,brushed,flats)*2.-1.;
      }
      // Attenuate machining lines before they are finer than a screen pixel.
      float toolMark(float cycles){
        float filterWidth=fwidth(cycles);
        return sin(6.2831853*cycles)*(1.-smoothstep(.16,.52,filterWidth));
      }
      // Isotropic microfacets from the independent noise channel of the machining map.
      // Local arc length keeps the pattern attached to each rotating hexagon.
      vec3 castGrain(float angle){
        vec2 uv=vec2(localPos.x,angle*43.9823)/(512.*surfaceParams.x)+vec2(phase,.37);
        vec2 d=vec2(1./512.,0.);
        float h=texture2D(finish,uv).b;
        vec2 slope=vec2(texture2D(finish,uv+d.xy).b-texture2D(finish,uv-d.xy).b,
                        texture2D(finish,uv+d.yx).b-texture2D(finish,uv-d.yx).b);
        float coarse=texture2D(finish,uv*.29+vec2(.17,.61)).b;
        return vec3(slope,1.55*(h-.5)+.45*(coarse-.5));
      }
      vec3 shadeSteel(out vec3 shadingNormal,out vec3 grainAxis,out float surfaceRoughness,out float shadow){
        vec3 N=normalize(norm), V=normalize(cameraPosition-pos);
        float radius=length(localPos.yz);
        float face=smoothstep(.71,.98,abs(N.x));
        float flatWeight=smoothstep(6.75,6.99,radius)*(1.-smoothstep(.03,.27,abs(N.x)));
        float a=atan(localPos.z,localPos.y)/6.2831853;
        float b=atan(-localPos.z,-localPos.y)/6.2831853+.5;
        vec4 grain=mix(grainAt(a,radius,face,flatWeight),grainAt(b,radius,face,flatWeight),
                       smoothstep(.27,.44,abs(a)));
        float rings=toolMark(radius*13.2+phase+.055*sin(radius*23.));
        float cuts=toolMark(localPos.x*16.4+phase+.036*sin(localPos.x*14.));
        float lathe=mix(cuts,rings,face)*(1.-flatWeight);
        // Quiet, polished thread flanks. Keep the helix readable at grazing angles.
        float threadBand=smoothstep(4.48,4.66,radius)*(1.-smoothstep(5.23,5.43,radius));
        float thread=threadBand*(1.-face);
        float strength=surfaceGain*mix(.66,1.,flatWeight)*(1.-.64*thread);
        vec3 around=normalize(vec3(0.,-pos.z,pos.y));
        vec3 across=normalize(cross(around,N));
        vec3 tangent=normalize(mix(around,across,flatWeight));
        vec3 bitangent=normalize(cross(N,tangent));
        // Finer interrupted cuts, crossing the long brush marks at a shallow angle.
        vec2 detailUV=vec2(localPos.x*.17+localPos.z*.037,radius*.23+localPos.y*.41+phase);
        vec4 detail=texture2D(finish,detailUV)*2.-1.;
        float scratch=(texturedSteel?0.:scratchGain)*flatWeight*smoothstep(.43,.86,-detail.r);
        float slope=.074*grain.g+.016*grain.r+.028*lathe+.14*scratch*detail.g;
        vec3 granules=vec3(0.);
        if(texturedSteel){
          granules=mix(castGrain(a),castGrain(b),smoothstep(.27,.44,abs(a)));
          strength=(1.-flatWeight)*(1.-.64*thread)*turnParams.y;
          slope=.058*grain.g+.016*grain.r+.048*lathe;
          N=normalize(N+.30*flatWeight*surfaceParams.y*
                      (tangent*granules.x+bitangent*granules.y));
        }
        N=normalize(N+strength*(bitangent*slope+tangent*grain.b*.009));
        vec3 R=reflect(-V,N);
        float nv=clamp(dot(N,V),0.,1.);
        float micro=clamp(rough*roughScale+.052*flatWeight-.035*thread+
                          strength*(.086*grain.a+.021*grain.r+.009*lathe+.08*scratch),.10,.58);
        if(texturedSteel){
          float satin=mix(.19,.57,surfaceParams.w)*roughScale+.085*granules.z*surfaceParams.z;
          micro=clamp(mix(micro*(1.12-.60*turnParams.x),satin,flatWeight),.085,.72);
        }
        float blur=2.*micro*micro;
        vec3 steelColor=mix(tint,vec3(.652,.642,.632),.67);
        if(texturedSteel)steelColor=steelTint;
        vec3 f0=mix(vec3(.04),steelColor,metallic);
        vec3 fresnel=f0+(1.-f0)*pow(1.-nv,5.);
        vec3 light=vec3(0.);
        for(int i=0;i<7;i++){
          Panel s=panels[i];
          vec3 d=s.center-pos;
          float z=dot(d,s.normal);
          float rz=dot(R,s.normal);
          // Project the anisotropic highlight onto each emitter's axes.
          float spreadU=blur*mix(1.,mix(.58,1.48,pow(abs(dot(s.u,bitangent)),2.)),stretch);
          float spreadV=blur*mix(1.,mix(.58,1.48,pow(abs(dot(s.v,bitangent)),2.)),stretch);
          if(baseline>.5){
            spreadU=blur*mix(.58,1.48,pow(abs(dot(s.u,bitangent)),2.));
            spreadV=blur*mix(.58,1.48,pow(abs(dot(s.v,bitangent)),2.));
          }
          float u=coverage(dot(d,s.u),z,s.halfSize.x,dot(R,s.u),rz,spreadU);
          float v=coverage(dot(d,s.v),z,s.halfSize.y,dot(R,s.v),rz,spreadV);
          float facing=smoothstep(-.025,.08,rz)*step(.0,z);
          float area=4.*s.halfSize.x*s.halfSize.y;
          float diffuse=max(dot(N,d)/max(length(d),.001),0.)*area/(3.14159*dot(d,d)+area)*step(.0,z);
          light+=s.radiance*(fresnel*u*v*facing+tint*(1.-metallic)*diffuse);
        }
        // Approximate the loss of indirect light inside the bore and at the shoulders.

        float x=abs(pos.x);
        float bore=mix(.09,1.,smoothstep(3.05,3.65,radius));
        float gap=max(0.,min(x-3.,nutCenter-7.-x));
        float shoulder=mix(.35,1.,smoothstep(0.,2.6,gap));
        float ao=bore*mix(shoulder,1.,smoothstep(5.25,6.5,radius));
        float valley=thread*(1.-smoothstep(4.66,5.13,radius));
        ao*=1.-.32*valley;
        float brushedValue=1.+strength*(-.16*scratch+.26*grain.r+.044*grain.b+.055*grain.a+.045*lathe);
        if(texturedSteel)brushedValue*=max(.15,1.+.44*granules.z*surfaceParams.z*flatWeight);
        vec3 color=(light+.036*steelColor)*ao*brushedValue;
        shadingNormal=N;
        grainAxis=tangent;
        surfaceRoughness=micro;
        shadow=ao*contactVisibility(norm);
        return color*shadow/max(ao,.001);
      }`;

function physicalSteel(original){
  const mat=new THREE.MeshPhysicalMaterial({
    color:original.uniforms.tint.value, metalness:original.uniforms.metallic.value,
    roughness:original.uniforms.rough.value
  });
  if(original.defines.SLU_THREAD)mat.defines.SLU_THREAD=1;
  mat.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,original.uniforms);
    shader.vertexShader='varying vec3 pos, norm, localPos;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>',`#include <begin_vertex>
      localPos=position;
      pos=(modelMatrix*vec4(position,1.)).xyz;
      norm=mat3(modelMatrix)*normal;`);
    shader.fragmentShader=studioShader+'\n'+shader.fragmentShader
      .replace('#include <normal_fragment_maps>',`
        vec3 steelNormal, grainAxis;
        float steelRoughness, steelShadow;
        vec3 studioLight=shadeSteel(steelNormal,grainAxis,steelRoughness,steelShadow);
        normal=normalize(mat3(viewMatrix)*steelNormal);
        roughnessFactor=steelRoughness;
        #ifdef USE_ANISOTROPY
          vec3 along=normalize(mat3(viewMatrix)*grainAxis);
          vec3 transverse=normalize(cross(normal,along));
          tbn=mat3(transverse,cross(normal,transverse),normal);
        #endif`)
      .replace('#include <opaque_fragment>',`
        // Near-field analytic lights supply parallax. Blend the filtered
        // studio reflection instead of counting the same emitters twice.
        outgoingLight=studioLight;
        #ifdef USE_ENVMAP
          outgoingLight=studioLight*(1.-.54*min(envMapIntensity,1.))
            +totalSpecular*steelShadow*.61;
        #endif
        #ifdef SLU_THREAD
          outgoingLight=coatThread(outgoingLight,localPos);
        #endif
        #include <opaque_fragment>`);
  };
  return mat;
}

// The ranges are also used to validate saved presets.
const steelControls=[
  ['grainSize','Размер зерна, мм',.005,.5,.001],
  ['relief','Высота рельефа',0,2,.01],
  ['grainContrast','Контраст зерна',0,2,.01],
  ['matte','Матовость',0,1,.01],
  ['polish','Полировка',0,1,.01],
  ['turning','Токарные риски',0,2,.01]
];

// Validate the whole file before changing any part of the scene.
function readPreset(data){
  function check(ok,key){
    if(!ok)throw new Error('Некорректный параметр «'+key+'».');
  }
  function number(value,min,max,key){
    check(Number.isFinite(value)&&value>=min&&value<=max,key);
    return value;
  }
  function group(raw,ranges,flags,colors=[]){
    check(raw&&typeof raw==='object'&&!Array.isArray(raw),'настройки');
    const out={};
    for(const [k,[min,max]] of Object.entries(ranges)){
      if(k in raw)out[k]=number(raw[k],min,max,k);
    }
    for(const k of flags)if(k in raw){
      check(typeof raw[k]==='boolean',k);
      out[k]=raw[k];
    }
    for(const k of colors)if(k in raw){
      check(typeof raw[k]==='string'&&/^#[0-9a-f]{6}$/i.test(raw[k]),k);
      out[k]=raw[k];
    }
    return out;
  }
  if(!data?.camera||!Array.isArray(data.lights))throw new Error('Выберите JSON из Playground SolydLok.');
  const cam=data.camera;
  const target=cam.target??[0,0,0];
  check(Array.isArray(target)&&target.length===3,'центр камеры');
  const point=([x,y,z])=>{
    for(const v of [x,y,z])number(v,-1e6,1e6,'камера');
    return new THREE.Vector3(x,z,-y);
  };
  const position=point([cam.X,cam.Y,cam.Z]),center=point(target);
  check(position.distanceTo(center)>.001,'расстояние камеры');
  const fov=cam.verticalFov===undefined?null:number(cam.verticalFov,.01,179.99,'угол обзора');
  const frame=data.blenderFrame===undefined?
    60*number(data.turns??0,0,6.500001,'обороты')/6.5:
    number(data.blenderFrame,10,135,'кадр')-10;
  const bounds=[-200,200],angles=[-180,180];
  check(data.lights.length===defaults.length,'число источников света');
  const sources=defaults.map(({name})=>{
    const light=data.lights.find(l=>l?.name===name);
    check(light,name);
    return group(light,{power:[0,.25],width:[.1,300],height:[.1,300],
      x:bounds,y:bounds,z:bounds,roll:angles,yaw:angles,tilt:angles},['enabled'],['color']);
  });
  const lines=readPressure(data.pressureLines??{});
  const material=group(data.photorealism??{},{reflection:[0,1.6],anisotropy:[0,.95],
    roughness:[.5,1.8],occlusion:[0,1.5],radius:[.3,6],grain:[0,2],scratches:[0,2],
    exposure:[.3,2],...Object.fromEntries(steelControls.map(([key,,min,max])=>[key,[min,max]]))
  },['pbr','hdr','gtao','texture'],['steelTint']);
  if(data.photorealism?.finishType!==undefined){
    check(['brushed','textured'].includes(data.photorealism.finishType),'тип стали');
    material.finishType=data.photorealism.finishType;
  }
  // Files exported before the Photorealism panel used the original steel shader.
  if(data.photorealism===undefined)Object.assign(material,{
    pbr:false,hdr:false,gtao:false,anisotropy:.95,scratches:0
  });
  const background=group(data,{},[],['background']).background??'#000000';
  const hardening=readHardening(data.surfaceHardening);
  const coating=readCoating(data.threadCoating);
  const nutRPM=data.nutRPM===undefined?1.5:number(data.nutRPM,0,30,'вращение гаек');
  const nutPhase=data.nutPhase===undefined?0:number(data.nutPhase,0,1,'угол гаек');
  return {position,center,fov,frame,sources,lines,material,background,hardening,coating,nutRPM,nutPhase};
}

// Extra turns are measured in each nut's local X axis. The left nut's rest
// quaternion already reverses that axis. Never feed these turns into axial travel.
function createNutSpin(){
  let phase=0,velocity=0,lastTime=0,travel=0,align=null;
  function reset(){
    phase=velocity=lastTime=travel=0;
    align=null;
  }
  function move(next,rpm,now){
    if(next<=0){reset();return}
    const target=rpm/60;
    if(!travel){
      lastTime=now;
      // The scrubber has no fixed time scale. Start above cruising speed and coast down.
      velocity=target*3;
    }
    if(next<travel&&next<16){
      // Capture the nearest full turn once, so crossing half a turn cannot flip the correction.
      align??={from:travel,offset:phase-Math.round(phase)};
      align.time=now;
      phase=align.offset*THREE.MathUtils.smoothstep(next,0,align.from);
      velocity=0;
    }else if(next>travel)align=null;
    travel=next;
  }
  function tick(rpm,now){
    if(!travel)return false;
    const dt=Math.max(0,Math.min(.08,(now-lastTime)/1000));
    lastTime=now;
    if(align&&now-align.time<220)return rpm>0;
    align=null;
    if(!rpm){velocity=0;return false}
    const target=rpm/60,tau=.52;
    const decay=Math.exp(-dt/tau);
    // Exact integral of exponential damping, independent of display refresh rate.
    phase=(phase+target*dt+(velocity-target)*tau*(1-decay))%1;
    velocity=target+(velocity-target)*decay;
    return true;
  }
  function restore(value,rpm){
    if(!travel)return;
    phase=value;
    velocity=rpm/60;
  }
  return {move,tick,reset,restore,get phase(){return phase}};
}

// One rig for the editor and scroll-controlled page.
function createFittingRig(model){
  // Active Blender frames 10–135, excluding the stationary holds.
  const axis=new THREE.Vector3(1,0,0);
  const spin=new THREE.Quaternion();
  const freeSpin=createNutSpin();
  const nuts=model.children.filter(part=>part.name.includes('SLN'));
  function rotateNuts(turnCount){
    spin.setFromAxisAngle(axis,2*Math.PI*turnCount);
    for(const nut of nuts)nut.quaternion.copy(nut.userData.rest).multiply(spin);
  }
  function pose(frameNumber,rpm){
    const smooth=(start,end)=>THREE.MathUtils.smoothstep(frameNumber,start,end);
    const revolutions=6.5*THREE.MathUtils.clamp((frameNumber-10)/60,0,1);
    const spread=smooth(70,135);
    const nutTravel=revolutions+32.5*spread; // 1 mm pitch until release
    const rearTravel=21*smooth(66,114);
    const frontTravel=10*smooth(83,131);
    nutCenter.value=13.5+nutTravel;
    freeSpin.move(frameNumber-70,rpm,performance.now());
    rotateNuts(revolutions+freeSpin.phase);
    for(const part of model.children){
      const {side,x}=part.userData;
      if(part.name.includes('SLN')){
        part.position.x=x+side*nutTravel;
      }else if(part.name.includes('SLFB')){
        part.position.x=x+side*rearTravel;
      }else if(part.name.includes('SLFF')){
        part.position.x=x+side*frontTravel;
      }
    }
    return {revolutions,spread};
  }

  function advance(rpm,now){
    const previous=freeSpin.phase;
    const running=freeSpin.tick(rpm,now);
    if(previous!==freeSpin.phase)rotateNuts(6.5+freeSpin.phase);
    return {running,changed:previous!==freeSpin.phase};
  }
  return {pose,advance,rotateNuts,freeSpin};
}

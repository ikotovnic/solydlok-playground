'use strict';

// Screen-space horizon integration in view space. Dimensions are millimetres.
// Use the geometric normal so fine machining marks do not cause self-shadowing.
const contactShader = `
uniform sampler2D partDepth;
uniform vec2 screenSize;
uniform mat4 invProjection;
uniform float aoRadius, aoStrength;
vec3 viewPoint(vec2 uv,float depth){
  vec4 p=invProjection*vec4(uv*2.-1.,depth*2.-1.,1.);
  return p.xyz/p.w;
}
float contactVisibility(vec3 surfaceNormal){
  if(aoStrength<=0.)return 1.;
  vec2 uv=gl_FragCoord.xy/screenSize;
  vec3 p=viewPoint(uv,gl_FragCoord.z);
  vec3 eye=normalize(-p);
  vec3 n=normalize(mat3(viewMatrix)*surfaceNormal);
  vec2 metric=2.*vec2(invProjection[0][0],invProjection[1][1]);
  vec2 radiusUV=aoRadius/(-p.z*metric);
  float sum=0.,full=0.;
  for(int slice=0;slice<3;slice++){
    float phi=(float(slice)+.25)*1.04719755;
    vec2 stepDir=vec2(cos(phi),sin(phi));
    vec3 planeNormal=normalize(cross(vec3(stepDir,0.),eye));
    vec3 axis=cross(eye,planeNormal);
    vec2 projected=vec2(dot(n,eye),dot(n,axis));
    float len=max(length(projected),.0001);
    float angle=atan(projected.y,max(projected.x,.00001));
    for(int j=0;j<2;j++){
      float signDir=j==0?1.:-1.;
      float a=angle*signDir;
      float limit=1.57079633+a;
      float horizon=cos(limit);
      for(int k=1;k<=4;k++){
        float f=float(k)*.25;
        vec2 q=uv+signDir*stepDir*radiusUV*f*f;
        if(any(lessThan(q,vec2(0.)))||any(greaterThan(q,vec2(1.))))continue;
        float z=texture2D(partDepth,q).r;
        if(z>=1.)continue;
        vec3 delta=viewPoint(q,z)-p;
        float dist=length(delta);
        if(dist<.015||dist>aoRadius||dot(delta,n)<.012+.025*dist)continue;
        float c=dot(delta,eye)/dist;
        horizon=max(horizon,mix(c,cos(limit),smoothstep(.25,1.,dist/aoRadius)));
      }
      float h=acos(clamp(horizon,-1.,1.));
      // Integral of cos(theta-a)*sin(theta) over each visible arc.
      sum+=len*(cos(a)+2.*h*sin(a)-cos(2.*h-a));
      full+=len*(cos(a)+2.*limit*sin(a)-cos(2.*limit-a));
    }
  }
  return clamp(1.-aoStrength*(1.-sum/max(full,.001)),.12,1.);
}`;

// Capture the seven actual light cards into a linear HDR cube, then filter
// by roughness. The studio is visible in reflections only.
function studioProbe(renderer){
  const room=new THREE.Scene();
  room.background=new THREE.Color(.021,.023,.027);
  const plane=new THREE.PlaneGeometry();
  const cards=panels.map(()=>{
    const card=new THREE.Mesh(plane,new THREE.MeshBasicMaterial({
      side:THREE.BackSide,toneMapped:false
    }));
    room.add(card);
    return card;
  });
  const generator=new THREE.PMREMGenerator(renderer);
  let target;
  return ()=>{
    cards.forEach((card,i)=>{
      const p=panels[i];
      card.position.copy(p.center);
      card.scale.set(2*p.halfSize.x,2*p.halfSize.y,1);
      card.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(p.u,p.v,p.normal));
      card.material.color.fromArray(p.radiance.clone().clampScalar(0,100).toArray());
      card.visible=p.radiance.lengthSq()>0;
    });
    const previous=target;
    target=generator.fromScene(room,0,.1,600);
    previous?.dispose();
    return target.texture;
  };
}

function createPhotorealism(renderer,scene,camera,model,requestRender){
  const available=renderer.capabilities.isWebGL2&&renderer.extensions.has('EXT_color_buffer_float');
  const depthOK=renderer.capabilities.isWebGL2||renderer.extensions.has('WEBGL_depth_texture');
  const defaults={pbr:true,hdr:available,reflection:.68,anisotropy:.48,roughness:1,
    gtao:depthOK,occlusion:.76,radius:2.2,texture:true,grain:1,scratches:.75,exposure:1,
    finishType:'textured',grainSize:.02,relief:2,grainContrast:0,
    matte:.44,polish:.71,turning:1,steelTint:'#d7d2ce'};
  const config={...defaults};
  const depth=new THREE.WebGLRenderTarget(1,1,{depthTexture:new THREE.DepthTexture(1,1)});
  const depthMaterial=new THREE.MeshDepthMaterial({colorWrite:false});
  const params={
    partDepth:{value:null},screenSize:{value:new THREE.Vector2()},
    invProjection:{value:camera.projectionMatrixInverse},aoRadius:{value:0},aoStrength:{value:0},
    texturedSteel:{value:false},steelTint:{value:new THREE.Color()},
    surfaceParams:{value:new THREE.Vector4()},turnParams:{value:new THREE.Vector2()},
    baseline:{value:0},surfaceGain:{value:1},scratchGain:{value:1},roughScale:{value:1},stretch:{value:1}
  };
  const pairs=model.children.map(part=>{
    part.layers.enable(1);
    const original=part.material;
    Object.assign(original.uniforms,params);
    const physical=physicalSteel(original);
    physical.userData.baseTint=physical.color.clone();
    return {part,original,physical};
  });
  let capture,environment,dirty=true,lastCapture=-Infinity,timeout;
  const lastMatrix=new THREE.Matrix4(),lastProjection=new THREE.Matrix4();
  let depthDirty=true;
  let before=false;
  let omit='';
  function applyPass(){
    params.texturedSteel.value=!before&&config.texture&&omit!=='texture'&&config.finishType==='textured';
    params.aoStrength.value=!before&&omit!=='gtao'&&config.gtao?config.occlusion:0;
    params.surfaceGain.value=before?1:config.texture&&omit!=='texture'?config.grain:0;
    params.scratchGain.value=!before&&config.texture&&omit!=='texture'?config.scratches:0;
    for(const {part,original,physical} of pairs){
      part.material=!before&&config.pbr&&omit!=='pbr'?physical:original;
    }
  }
  const compare=document.getElementById('compare');
  function apply(){
    compare?.setAttribute('aria-pressed',String(before));
    if(compare)compare.textContent=before?'Показать после':'Показать до';
    params.baseline.value=before?1:0;
    renderer.toneMappingExposure=before?1:config.exposure;
    applyPass();
    params.roughScale.value=config.roughness;
    params.stretch.value=config.anisotropy;
    params.surfaceParams.value.set(config.grainSize,config.relief,config.grainContrast,config.matte);
    params.turnParams.value.set(config.polish,config.turning);
    params.steelTint.value.set(config.steelTint);
    params.aoRadius.value=config.radius;
    if(before)params.roughScale.value=1;
    for(const {physical} of pairs){
      physical.anisotropy=config.anisotropy;
      physical.color.copy(params.texturedSteel.value?params.steelTint.value:physical.userData.baseTint);
      physical.envMapIntensity=config.hdr?config.reflection:0;
      physical.needsUpdate=true;
    }
    requestRender();
  }
  const box=document.getElementById('photoControls');
  const sync=[];
  if(box){
    for(const [key,title,supported] of [['pbr','PBR',true],['hdr','HDR / PMREM',available],
        ['gtao','GTAO',depthOK],['texture','Микрофактура',true]]){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';
      input.disabled=!supported;
      input.onchange=()=>{config[key]=input.checked;syncControls()};
      label.append(input,title);
      box.querySelector('.options').append(label);
      sync.push(()=>{input.checked=config[key];input.disabled=!supported||(key==='hdr'&&!config.pbr)});
    }
    const adjustments=box.querySelector('.adjustments');
    const material=document.createElement('label'),select=document.createElement('select');
    material.className='finish-choice';
    select.add(new Option('Шлифованная сталь','brushed'));
    select.add(new Option('Фактурная сталь','textured'));
    material.append('Материал',select);
    adjustments.append(material);
    const extra=document.createElement('div');
    adjustments.append(extra);
    const color=document.createElement('input'),tintRow=document.createElement('label');
    color.type='color';
    tintRow.className='finish-choice';
    tintRow.append('Цвет металла',color);
    extra.append(tintRow);
    color.oninput=()=>{config.steelTint=color.value;before=false;apply()};
    select.onchange=()=>{config.finishType=select.value;config.texture=true;syncControls()};
    sync.push(()=>{
      select.value=config.finishType;
      extra.hidden=config.finishType!=='textured';
      color.value=config.steelTint;
      color.disabled=!config.texture;
    });
    for(const [key,title,min,max,step,group] of [
      ...steelControls.map(row=>[...row,'textured']),
      ['reflection','Отражения',0,1.6,.01,'hdr'],['anisotropy','Анизотропия',0,.95,.01],
      ['roughness','Шероховатость ×',.5,1.8,.01],['occlusion','Тени',0,1.5,.01,'gtao'],
      ['radius','Радиус, мм',.3,6,.1,'gtao'],['grain','Шлифовка',0,2,.01,'texture'],
      ['scratches','Микроцарапины',0,2,.01,'texture'],['exposure','Экспозиция ×',.3,2,.01]
    ]){
      const label=document.createElement('label'),slider=document.createElement('input'),out=document.createElement('output');
      Object.assign(slider,{type:'range',min,max,step});
      label.className='param';
      label.append(title,slider,out);
      (group==='textured'?extra:adjustments).append(label);
      slider.oninput=()=>{config[key]=slider.valueAsNumber;out.value=slider.value;before=false;apply()};
      sync.push(()=>{
        slider.value=out.value=config[key];
        if(group==='texture')label.hidden=config.finishType==='textured';
        slider.disabled=group==='textured'?!config.texture:!!group&&(!config[group]||(group==='hdr'&&!config.pbr));
      });
    }
  }
  function syncControls(){before=false;sync.forEach(fn=>fn());apply()}
  function reset(){Object.assign(config,defaults);syncControls()}
  if(box)document.getElementById('resetPhoto').onclick=reset;
  if(compare)compare.onclick=()=>{before=!before;apply()};
  reset();
  return {
    config,reset,
    get comparing(){return before},
    get depthBytes(){return depth.width*depth.height*8},
    setPass(key){
      if(key===omit)return;
      if(omit==='hdr'||key==='hdr')scene.environment=key==='hdr'?null:environment;
      omit=key;
      applyPass();
    },
    load(values){
      // Older saved scenes predate the material selector.
      Object.assign(config,defaults,{finishType:'brushed'},values);
      config.hdr=config.hdr&&available;
      config.gtao=config.gtao&&depthOK;
      syncControls();
    },
    lightingChanged(){dirty=true;requestRender()},
    geometryChanged(){depthDirty=true},
    update(){
      if(!before&&config.pbr&&config.hdr&&dirty){
        const wait=140-(performance.now()-lastCapture);
        clearTimeout(timeout);
        if(wait<=0){
          capture??=studioProbe(renderer);
          environment=capture();
          scene.environment=omit==='hdr'?null:environment;
          lastCapture=performance.now();
          dirty=false;
        }else timeout=setTimeout(requestRender,wait+1);
      }
      if(!params.aoStrength.value)return;
      camera.updateMatrixWorld();
      const size=renderer.getDrawingBufferSize(params.screenSize.value);
      if(!depthDirty&&lastMatrix.equals(camera.matrixWorld)&&lastProjection.equals(camera.projectionMatrix)
         &&depth.width===size.x&&depth.height===size.y)return;
      depth.setSize(size.x,size.y);
      lastMatrix.copy(camera.matrixWorld);
      lastProjection.copy(camera.projectionMatrix);
      const mask=camera.layers.mask;
      const old=renderer.getRenderTarget();
      camera.layers.set(1);
      scene.overrideMaterial=depthMaterial;
      try{
        renderer.setRenderTarget(depth);
        renderer.render(scene,camera);
        params.partDepth.value=depth.depthTexture;
        depthDirty=false;
      }finally{
        renderer.setRenderTarget(old);
        scene.overrideMaterial=null;
        camera.layers.mask=mask;
      }
    }
  };
}

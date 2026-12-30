'use strict';
const byId=id=>document.getElementById(id);
function lightEditor(refresh){
  const params=[
    ['power','Мощность, Вт',0,.25,.0001],
    ['width','Ширина, мм',.1,300,.01],['height','Высота, мм',.1,300,.01],
    ['x','X, мм',-200,200,.1],['y','Y, мм',-200,200,.1],['z','Z, мм',-200,200,.1],
    ['yaw','Поворот, °',-180,180,.1],['tilt','Наклон, °',-180,180,.1],['roll','Крен, °',-180,180,.1]
  ];
  const resets=lights.map((light,i)=>{
    const row=document.createElement('details');
    row.open=i===0;
    row.innerHTML='<summary><i></i>'+light.name+'<small></small></summary>'+
      '<div class="options"><input type="checkbox" aria-label="Включить '+light.name+'">'+
      '<input type="color" aria-label="Цвет '+light.name+'"><output></output><button>Сбросить</button></div>';
    const [enabled,color]=row.querySelectorAll('input');
    const update=()=>{
      panels[i]=makePanel(light);
      row.querySelector('small').textContent=light.enabled?light.power.toFixed(4)+' Вт':'Выкл.';
      row.querySelector('i').style.background=light.enabled?light.color:'#333';
      row.querySelector('output').textContent=light.color.toUpperCase();
      refresh();
    };
    enabled.onchange=()=>{light.enabled=enabled.checked;update()};
    color.oninput=()=>{light.color=color.value;update()};
    const fields=params.map(([key,label,min,max,step])=>{
      const container=document.createElement('div');
      container.className='param';
      container.textContent=label;
      const [slider,number]=['range','number'].map(type=>{
        const el=document.createElement('input');
        Object.assign(el,{type,min,max,step});
        el.setAttribute('aria-label',light.name+' '+label);
        container.append(el);
        return el;
      });
      slider.oninput=()=>{number.value=slider.value;light[key]=slider.valueAsNumber;update()};
      number.oninput=()=>{
        if(!Number.isFinite(number.valueAsNumber)||number.valueAsNumber<min||number.valueAsNumber>max)return;
        light[key]=number.valueAsNumber;
        slider.value=number.value;
        update();
      };
      number.onchange=()=>{number.value=light[key]};
      row.append(container);
      return ()=>{slider.value=number.value=light[key]};
    });
    function reset(values={}){
      Object.assign(light,defaults[i],values);
      enabled.checked=light.enabled;
      color.value=light.color;
      fields.forEach(set=>set());
      update();
    }
    row.querySelector('button').onclick=()=>reset();
    byId('sources').append(row);
    reset();
    return reset;
  });
  return (values=[])=>resets.forEach((reset,i)=>reset(values[i]));
}
async function init(){
  const canvas=document.querySelector('canvas');
  const renderer=new THREE.WebGLRenderer({canvas,antialias:true});
  renderer.toneMapping=THREE.AgXToneMapping;
  renderer.setClearColor(0x000000);
  const scene=new THREE.Scene();
  const camera=new THREE.PerspectiveCamera(30,1,1,500);
  camera.position.set(-71,34,65);
  camera.lookAt(0,0,0);
  camera.updateMatrixWorld();
  const lod=canvas.clientWidth<760?'mobile':'desktop';
  const res=await fetch('assets/models/SLU-6M-'+lod+'.glb');
  if(!res.ok)throw Error('SLU 6M: HTTP '+res.status);
  const model=assembly(await res.arrayBuffer());
  scene.add(model);
  const speed=byId('nutSpeed'),rate=byId('nutRate');
  function setSpeed(rpm){
    speed.value=rpm;
    rate.value=speed.valueAsNumber.toLocaleString('ru-RU');
    requestRender();
  }
  speed.oninput=()=>setSpeed(speed.valueAsNumber);
  byId('resetSpin').onclick=()=>setSpeed(1.5);
  const {pose,advance,rotateNuts,freeSpin}=createFittingRig(model);
  const controls=new THREE.OrbitControls(camera,canvas);
  controls.enableZoom=true;
  controls.minDistance=31;
  controls.maxDistance=350;
  controls.enablePan=true;
  controls.screenSpacePanning=true;
  controls.enableKeys=false;
  controls.enableDamping=true;
  controls.dampingFactor=.24;
  controls.panSpeed=controls.dampingFactor;
  controls.rotateSpeed=.18;
  controls.saveState();

  const turns=byId('turns');
  const initialDistance=camera.position.length();
  let frame=0;
  function requestRender(){
    if(!frame)frame=requestAnimationFrame(render);
  }
  const coating=createCoating(model,requestRender);
  const photo=createPhotorealism(renderer,scene,camera,model,requestRender);
  const pressure=createPressureLines(renderer,scene,requestRender,camera,controls,setBackground);
  const hardening=createHardening(renderer,model,camera,requestRender);
  const monitor=createPerformancePanel({renderer,scene,model,photo,pressure,hardening,lod,requestRender,resize});
  let framing=1;
  let importedFov=null, pendingImport=null;
  const label=document.querySelector('label[for="turns"]');
  function updatePose(){
    const frameNumber=10+turns.valueAsNumber;
    const {revolutions,spread}=pose(frameNumber,speed.valueAsNumber);
    const released=frameNumber>70;
    label.textContent=released?'Разведение деталей':'Отвинчивание гаек';
    const text=released?Math.round(spread*100)+' %':revolutions.toFixed(2).replace('.',',')+' об.';
    byId('turnValue').textContent=text;
    turns.setAttribute('aria-valuetext',label.textContent+' — '+text);
    // Compensate for the expanding envelope without losing the user's orbit or zoom.
    const nextFraming=1+1.32*spread;
    camera.position.sub(controls.target).multiplyScalar(nextFraming/framing).add(controls.target);
    framing=nextFraming;
    controls.minDistance=31*framing;
    controls.maxDistance=350*framing;
    camera.far=1000;
    photo.geometryChanged();
    hardening.pose(turns.valueAsNumber/125);
    requestRender();
  }
  function cameraXYZ(){
    const {x,y,z}=camera.position;
    return {X:x,Y:-z,Z:y};
  }
  function render(){
    frame=0;
    monitor.begin();
    const spinState=advance(speed.valueAsNumber,performance.now());
    if(spinState.running)requestRender();
    if(spinState.changed){
      photo.geometryChanged();
      hardening.geometryChanged();
    }
    controls.update();
    for(const [key,val] of Object.entries(cameraXYZ()))byId('cam'+key).textContent=val.toFixed(2);
    byId('distance').textContent='R '+camera.position.distanceTo(controls.target).toFixed(2)+' мм';
    coating.update(THREE.MathUtils.smoothstep(turns.valueAsNumber,85,115),performance.now());
    pressure.update();
    photo.update();
    renderer.render(scene,camera);
    hardening.render(monitor.skipHardening);
    monitor.end();
    if(pendingImport){
      const {name,preset}=pendingImport;
      pendingImport=null;
      const lines=scene.getObjectByName('Pressure Lines');
      const positionOK=camera.position.distanceTo(preset.position)<.001;
      const fieldOK=lines.position.distanceTo(new THREE.Vector3(
        pressure.config.x,pressure.config.z,-pressure.config.y))<.001 &&
        Math.abs(lines.scale.x-5.5*pressure.config.scale)<.001 &&
        lines.visible===pressure.config.enabled;
      const rotationOK=Math.abs(turns.valueAsNumber-preset.frame)<.006;
      if(!positionOK||!fieldOK||!rotationOK){
        const errors=[!positionOK&&'камера',!fieldOK&&'Pressure Lines',!rotationOK&&'разборка'];
        status.textContent='Не удалось восстановить полностью — '+errors.filter(Boolean).join(', ');
      }else{
        status.textContent='Применено · '+name+' · кадр '+Number((10+preset.frame).toFixed(2))+
          ' · PBR '+(photo.config.pbr?'вкл.':'выкл.')+' · линии '+(pressure.config.enabled?'×'+pressure.config.scale:'выкл.');
      }
    }
  }
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    renderer.setPixelRatio(Math.min(devicePixelRatio,2)*monitor.scale());
    renderer.setSize(w,h,false);
    camera.aspect=w/h;
    // Use the home distance only, so OrbitControls zoom is never cancelled.
    const halfHeight=Math.max(18,30/camera.aspect);
    camera.fov=importedFov??THREE.MathUtils.radToDeg(2*Math.atan(halfHeight/initialDistance));
    camera.updateProjectionMatrix();
    requestRender();
  }
  const picker=byId('backgroundColor'),hex=byId('backgroundHex');
  function setBackground(color){
    picker.value=color.toLowerCase();
    hex.value=color.toUpperCase();
    renderer.setClearColor(picker.value);
    pressure.backgroundChanged(picker.value);
    const {r,g,b}=new THREE.Color(picker.value);
    document.querySelector('header').classList.toggle('light',.2126*r+.7152*g+.0722*b>.32);
    requestRender();
  }
  picker.oninput=()=>setBackground(picker.value);
  hex.oninput=()=>{
    if(/^#?[0-9a-f]{6}$/i.test(hex.value))setBackground('#'+hex.value.replace('#',''));
  };
  hex.onblur=()=>setBackground(picker.value);
  hex.onkeydown=event=>{if(event.key==='Enter')hex.blur()};
  byId('backgroundReset').onclick=()=>setBackground('#000000');
  setBackground('#000000');
  const resetLights=lightEditor(photo.lightingChanged);
  turns.oninput=updatePose;
  controls.addEventListener('change',requestRender);
  const home=()=>{importedFov=null;resize();controls.reset();camera.position.set(-71,34,65).multiplyScalar(framing);controls.update();requestRender()};
  canvas.addEventListener('dblclick',home);
  byId('home').onclick=home;
  function showView(view){
    monitor.cancel();
    turns.value=view.frame-10;
    updatePose();
    controls.enableDamping=false;
    controls.update();
    controls.enableDamping=true;
    controls.target.copy(view.target());
    camera.position.copy(view.position);
    importedFov=view.fov;
    controls.update();
    resize();
  }
  byId('threadView').onclick=()=>showView(coatingView);
  byId('worldView').onclick=()=>showView(worldView);
  byId('reset').onclick=()=>{
    monitor.reset();
    pendingImport=null;
    status.textContent='';
    setBackground('#000000');
    resetLights();
    photo.reset();
    pressure.reset();
    hardening.reset();
    coating.reset();
    freeSpin.reset();
    setSpeed(1.5);
    turns.value=0;
    updatePose();
    home();
  };
  byId('toggle').onclick=()=>{
    const panel=byId('panel');
    panel.hidden=!panel.hidden;
    byId('toggle').setAttribute('aria-expanded',String(!panel.hidden));
  };
  const fileInput=byId('presetFile');
  const status=byId('presetStatus');
  byId('load').onclick=()=>fileInput.click();
  fileInput.onchange=async()=>{
    const file=fileInput.files[0];
    if(!file)return;
    fileInput.value='';
    pendingImport=null;
    status.textContent='Применяем настройки…';
    try{
      if(file.size>1024*1024)throw new Error('Файл настроек больше 1 МБ.');
      const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      monitor.cancel();
      if(data?.config&&data.points&&!data.lights){
        pressure.loadField(data);
        status.textContent='Загружено поле Pressure Lines · '+file.name;
        return;
      }
      const preset=readPreset(data);
      setBackground(preset.background);
      resetLights(preset.sources);
      photo.load(preset.material);
      pressure.reset(preset.lines);
      hardening.reset(preset.hardening);
      coating.reset(preset.coating);
      freeSpin.reset();
      setSpeed(preset.nutRPM);
      turns.value=preset.frame;
      updatePose();
      if(turns.valueAsNumber>60){
        freeSpin.restore(preset.nutPhase,speed.valueAsNumber);
        rotateNuts(6.5+freeSpin.phase);
      }
      controls.enableDamping=false;
      controls.update();
      controls.enableDamping=true;
      controls.target.copy(preset.center);
      camera.position.copy(preset.position);
      importedFov=preset.fov;
      resize();
      camera.updateProjectionMatrix();
      controls.update();
      pendingImport={preset,name:file.name};
      requestRender();
    }catch(error){
      status.textContent=error instanceof SyntaxError?'Не удалось прочитать JSON. Проверьте формат файла.':error.message;
    }
  };
  byId('save').onclick=()=>{
    const settings={
      background:picker.value,nutRPM:speed.valueAsNumber,nutPhase:(freeSpin.phase+1)%1,
      photorealism:photo.config,pressureLines:pressure.config,surfaceHardening:hardening.config,threadCoating:coating.config,
      axes:'Blender XYZ',lengthUnit:'mm',powerUnit:'W',angleUnit:'deg',
      camera:{...cameraXYZ(),verticalFov:camera.fov,target:[controls.target.x,-controls.target.z,controls.target.y]},
      turns:6.5*Math.min(1,turns.valueAsNumber/60),blenderFrame:10+turns.valueAsNumber,lights
    };
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(settings,null,2)],{type:'application/json'}));
    link.download='SolydLok-SLU-6M.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  new ResizeObserver(resize).observe(canvas);
  updatePose();
  resize();
}
init().catch(console.error);

/**
 * Launchpad — visor de modelos 3D (Bloque 4).
 *   LPVw3d.render('three', ctx) → Promise<{ destroy }>
 * Soporta glTF/GLB, OBJ, STL, PLY, DAE (vía three.js vendorizado) y OFF/X3D (parsers propios).
 */
(function () {
  'use strict';

  const H = () => window.LPVwBasic._h;
  const h = (...a) => H().h(...a);
  const pill = (...a) => H().pill(...a);

  async function viewThree(ctx) {
    const bytes = await ctx.bytes();
    await ctx.script('vendor/bundles/three-viewer.js');
    const L = window.LPThree;
    const THREE = L.THREE;
    const ext = ctx.info.ext;
    const stage = h('div', { class: 'vw-3dstage', 'data-vw-keys': '' });
    ctx.setBody(stage);

    const w = Math.max(300, stage.clientWidth || 800);
    const ht = Math.max(240, stage.clientHeight || 540);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x181a20);
    const camera = new THREE.PerspectiveCamera(45, w / ht, 0.01, 10000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, ht);
    stage.append(renderer.domElement);

    const controls = new L.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x334466, 1.1));
    const dir = new THREE.DirectionalLight(0xffffff, 1.0);
    dir.position.set(5, 10, 7);
    scene.add(dir);

    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const text = () => new TextDecoder('utf-8').decode(bytes);
    const defMat = () => new THREE.MeshStandardMaterial({ color: 0x6ea8fe, roughness: 0.55, metalness: 0.15, side: THREE.DoubleSide });
    let obj = null;

    if (ext === 'glb' || ext === 'gltf') {
      obj = await new Promise((res, rej) => new L.GLTFLoader().parse(ab, '', (g) => res(g.scene), rej));
    } else if (ext === 'obj') {
      obj = new L.OBJLoader().parse(text());
    } else if (ext === 'stl') {
      const geo = new L.STLLoader().parse(ab); geo.computeVertexNormals(); obj = new THREE.Mesh(geo, defMat());
    } else if (ext === 'ply') {
      const geo = new L.PLYLoader().parse(ab); geo.computeVertexNormals(); obj = new THREE.Mesh(geo, defMat());
    } else if (ext === 'dae') {
      obj = new L.ColladaLoader().parse(text()).scene;
    } else if (ext === 'off') {
      const m = ctx.parse.off.parse(text());
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      geo.computeVertexNormals();
      obj = new THREE.Mesh(geo, defMat());
    } else if (ext === 'x3d') {
      const meshes = ctx.parse.x3d.parse(text());
      obj = new THREE.Group();
      meshes.forEach((m) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
        geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
        geo.computeVertexNormals();
        obj.add(new THREE.Mesh(geo, defMat()));
      });
    } else {
      throw Object.assign(new Error('Formato 3D no soportado: ' + ext), { code: 'unsupported' });
    }

    scene.add(obj);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    obj.position.sub(center);
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const resetCam = () => {
      camera.position.set(maxDim * 1.4, maxDim * 1.0, maxDim * 1.4);
      camera.near = maxDim / 1000; camera.far = maxDim * 100; camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0); controls.update();
    };
    resetCam();

    let wire = false;
    ctx.actions('').append(
      pill('Alambre', (e) => { wire = !wire; e.currentTarget.classList.toggle('primary', wire); obj.traverse((n) => { if (n.isMesh && n.material) { const mats = Array.isArray(n.material) ? n.material : [n.material]; mats.forEach((m) => { m.wireframe = wire; }); } }); }, false, 'grid_on'),
      pill('Centrar', resetCam, false, 'center_focus_strong'));

    let raf = 0, dead = false;
    const ro = new ResizeObserver(() => {
      if (dead) return;
      const nw = stage.clientWidth, nh = stage.clientHeight;
      if (nw > 0 && nh > 0) { camera.aspect = nw / nh; camera.updateProjectionMatrix(); renderer.setSize(nw, nh); }
    });
    ro.observe(stage);
    const loop = () => { if (dead) return; raf = requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); };
    loop();
    ctx.status(ext.toUpperCase() + ' · ' + size.x.toFixed(2) + ' × ' + size.y.toFixed(2) + ' × ' + size.z.toFixed(2));

    return {
      destroy() {
        dead = true; cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
        renderer.dispose();
      },
    };
  }

  window.LPVw3d = {
    async render(id, ctx) {
      if (!window.LPVwBasic) await ctx.ext.load('vw-basic');
      return viewThree(ctx);
    },
  };
})();

// Visor 3D: three.js + cargadores de los formatos del corpus. Se empaqueta como IIFE (window.LPThree).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
window.LPThree = { THREE, OrbitControls, GLTFLoader, OBJLoader, STLLoader, PLYLoader, ColladaLoader };

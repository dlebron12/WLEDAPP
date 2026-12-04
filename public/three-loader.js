// Loads three.js (bundled in /vendor) for the 3D Brick Home, then tells house3d.js it's ready.
import * as THREE from '/vendor/three.module.min.js';

window.THREE = THREE;
window.dispatchEvent(new Event('three-ready'));

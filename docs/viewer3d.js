import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const gridEls = Array.from(document.querySelectorAll(".viewer-grid[data-viewer-grid]"));

if (gridEls.length > 0 && window.location.protocol !== "file:") {
    initVesselViewers(gridEls);
}

function initVesselViewers(grids) {
    const loader = new GLTFLoader();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const groups = new Map();
    const allPanes = [];

    for (const gridEl of grids) {
        const groupId = gridEl.dataset.viewerGrid;
        const canvas = gridEl.querySelector("canvas.vessel-webgl-canvas");
        const stageEls = Array.from(gridEl.querySelectorAll(".viewer-stage[data-src]"));

        const renderer = new THREE.WebGLRenderer({
            canvas,
            antialias: true,
            alpha: true,
            preserveDrawingBuffer: true,
            powerPreference: "high-performance",
        });
        renderer.autoClear = false;
        renderer.setPixelRatio(dpr);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;

        const group = {
            groupId,
            gridEl,
            canvas,
            renderer,
            width: 0,
            height: 0,
            needsFullClear: true,
            rafId: null,
            panes: [],
        };

        for (const stageEl of stageEls) {
            const statusEl = stageEl.querySelector(".viewer-status");
            const statusTextEl = stageEl.querySelector(".viewer-status-text");

            const scene = new THREE.Scene();

            const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.35);
            scene.add(hemi);

            const keyLight = new THREE.DirectionalLight(0xffffff, 1.65);
            keyLight.position.set(3, 5, 4);
            scene.add(keyLight);

            const fillLight = new THREE.DirectionalLight(0xe0e7ff, 0.75);
            fillLight.position.set(-4, -2, -3);
            scene.add(fillLight);

            const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 1000);
            const controls = new OrbitControls(camera, stageEl);
            controls.enableDamping = true;
            controls.dampingFactor = 0.09;
            controls.enablePan = false;
            controls.autoRotate = false;
            controls.autoRotateSpeed = 1.25;

            const pane = {
                group,
                stageEl,
                statusEl,
                statusTextEl,
                scene,
                camera,
                controls,
                src: stageEl.dataset.src,
                kind: stageEl.dataset.kind || "mesh",
                azimuthDeg: Number(stageEl.dataset.azimuth ?? 90),
                visible: false,
                loading: false,
                loaded: false,
                needsRender: true,
                initialCamPos: new THREE.Vector3(0, 0, 3),
            };

            controls.addEventListener("change", () => {
                pane.needsRender = true;
                scheduleGroup(group);
            });

            controls.addEventListener("start", () => {
                pane.needsRender = true;
                scheduleGroup(group);
            });

            group.panes.push(pane);
            allPanes.push(pane);
        }

        groups.set(groupId, group);
    }

    function mergeSceneFast(root, isVoxel) {
        root.updateMatrixWorld(true);

        const meshes = [];
        const pointClouds = [];
        let totalVerts = 0;
        let totalIndices = 0;
        let hasAnyColor = false;

        root.traverse((obj) => {
            if (obj.isMesh && obj.geometry && obj.geometry.attributes.position) {
                const g = obj.geometry;
                const posCount = g.attributes.position.count;
                const idxCount = g.index ? g.index.count : posCount;
                totalVerts += posCount;
                totalIndices += idxCount;
                if (g.attributes.color) hasAnyColor = true;
                meshes.push(obj);
            } else if (obj.isPoints && obj.geometry && obj.geometry.attributes.position) {
                pointClouds.push(obj);
            }
        });

        const resultGroup = new THREE.Group();

        if (meshes.length > 0 && totalVerts > 0) {
            const positions = new Float32Array(totalVerts * 3);
            const colors = hasAnyColor ? new Float32Array(totalVerts * 3) : null;
            const indices = new Uint32Array(totalIndices);

            let vOffset = 0;
            let iOffset = 0;

            for (let m = 0; m < meshes.length; m++) {
                const mesh = meshes[m];
                const geom = mesh.geometry;
                const posAttr = geom.attributes.position;
                const colAttr = geom.attributes.color || null;
                const idxAttr = geom.index;
                const e = mesh.matrixWorld.elements;
                const count = posAttr.count;

                // Transform positions directly without cloning geometry arrays
                if (!posAttr.isInterleavedBufferAttribute && posAttr.array instanceof Float32Array && posAttr.itemSize === 3) {
                    const src = posAttr.array;
                    for (let i = 0; i < count; i++) {
                        const s = i * 3;
                        const x = src[s];
                        const y = src[s + 1];
                        const z = src[s + 2];
                        const d = (vOffset + i) * 3;
                        positions[d] = e[0] * x + e[4] * y + e[8] * z + e[12];
                        positions[d + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
                        positions[d + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
                    }
                } else {
                    for (let i = 0; i < count; i++) {
                        const x = posAttr.getX(i);
                        const y = posAttr.getY(i);
                        const z = posAttr.getZ(i);
                        const d = (vOffset + i) * 3;
                        positions[d] = e[0] * x + e[4] * y + e[8] * z + e[12];
                        positions[d + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
                        positions[d + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
                    }
                }

                if (colors) {
                    if (colAttr && !colAttr.isInterleavedBufferAttribute && colAttr.array instanceof Uint8Array && colAttr.normalized) {
                        const src = colAttr.array;
                        const stride = colAttr.itemSize;
                        for (let i = 0; i < count; i++) {
                            const s = i * stride;
                            const d = (vOffset + i) * 3;
                            colors[d] = src[s] / 255;
                            colors[d + 1] = src[s + 1] / 255;
                            colors[d + 2] = src[s + 2] / 255;
                        }
                    } else if (colAttr) {
                        for (let i = 0; i < count; i++) {
                            const d = (vOffset + i) * 3;
                            colors[d] = colAttr.getX(i);
                            colors[d + 1] = colAttr.getY(i);
                            colors[d + 2] = colAttr.getZ(i);
                        }
                    } else {
                        for (let i = 0; i < count; i++) {
                            const d = (vOffset + i) * 3;
                            colors[d] = 1;
                            colors[d + 1] = 1;
                            colors[d + 2] = 1;
                        }
                    }
                }

                if (idxAttr) {
                    const idxCount = idxAttr.count;
                    const idxArr = idxAttr.array;
                    if (!idxAttr.isInterleavedBufferAttribute && idxArr) {
                        for (let i = 0; i < idxCount; i++) {
                            indices[iOffset + i] = idxArr[i] + vOffset;
                        }
                    } else {
                        for (let i = 0; i < idxCount; i++) {
                            indices[iOffset + i] = idxAttr.getX(i) + vOffset;
                        }
                    }
                    iOffset += idxCount;
                } else {
                    for (let i = 0; i < count; i++) {
                        indices[iOffset + i] = vOffset + i;
                    }
                    iOffset += count;
                }

                vOffset += count;
            }

            const mergedGeom = new THREE.BufferGeometry();
            mergedGeom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
            if (colors) {
                mergedGeom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
            }
            mergedGeom.setIndex(new THREE.BufferAttribute(indices, 1));

            if (!isVoxel) {
                mergedGeom.computeVertexNormals();
            }

            const material = new THREE.MeshStandardMaterial({
                vertexColors: hasAnyColor,
                color: hasAnyColor ? 0xffffff : 0x64748b,
                roughness: isVoxel ? 0.68 : 0.58,
                metalness: 0.04,
                flatShading: isVoxel,
            });
            resultGroup.add(new THREE.Mesh(mergedGeom, material));
        }

        for (const pts of pointClouds) {
            const geom = pts.geometry.clone();
            geom.applyMatrix4(pts.matrixWorld);
            const hasColor = Boolean(geom.attributes.color);
            const ptMat = new THREE.PointsMaterial({
                size: 0.02,
                sizeAttenuation: true,
                vertexColors: hasColor,
                color: hasColor ? 0xffffff : 0x1d4ed8,
            });
            resultGroup.add(new THREE.Points(geom, ptMat));
        }

        // Dispose original parsed geometries to free memory promptly
        root.traverse((obj) => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) {
                if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
                else obj.material.dispose();
            }
        });

        return resultGroup;
    }

    function loadPane(pane) {
        if (pane.loading || pane.loaded) return;
        pane.loading = true;

        loader.load(
            pane.src,
            (gltf) => {
                const isVoxel = pane.kind === "voxel";
                const model = mergeSceneFast(gltf.scene, isVoxel);

                const box = new THREE.Box3().setFromObject(model);
                const center = box.getCenter(new THREE.Vector3());
                const size = box.getSize(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 1;

                model.position.sub(center);

                model.traverse((child) => {
                    if (child.isPoints && child.material) {
                        child.material.size = maxDim * 0.015;
                    }
                });

                pane.scene.add(model);

                const fovRad = THREE.MathUtils.degToRad(pane.camera.fov);
                const dist = ((maxDim / 2) / Math.tan(fovRad / 2)) * 1.48;
                const azRad = THREE.MathUtils.degToRad(pane.azimuthDeg);

                pane.initialCamPos.set(
                    Math.sin(azRad) * dist,
                    dist * 0.16,
                    Math.cos(azRad) * dist
                );
                pane.camera.position.copy(pane.initialCamPos);
                pane.camera.near = Math.max(maxDim * 0.005, 0.001);
                pane.camera.far = maxDim * 30;
                pane.camera.updateProjectionMatrix();

                pane.controls.target.set(0, 0, 0);
                pane.controls.minDistance = maxDim * 0.45;
                pane.controls.maxDistance = maxDim * 5.0;
                pane.controls.update();

                pane.loaded = true;
                pane.loading = false;
                pane.needsRender = true;

                if (pane.statusEl) {
                    pane.statusEl.classList.add("hidden");
                }
                scheduleGroup(pane.group);
            },
            (xhr) => {
                if (!pane.statusTextEl) return;
                if (xhr.lengthComputable && xhr.total > 0) {
                    const pct = Math.min(100, Math.round((xhr.loaded / xhr.total) * 100));
                    pane.statusTextEl.textContent = `Loading ${pct}%`;
                } else if (xhr.loaded > 0) {
                    const mb = (xhr.loaded / (1024 * 1024)).toFixed(1);
                    pane.statusTextEl.textContent = `Loading ${mb} MB`;
                }
            },
            () => {
                pane.loading = false;
                if (pane.statusTextEl) {
                    pane.statusTextEl.textContent = "Failed to load 3D model";
                }
                if (pane.statusEl) {
                    pane.statusEl.classList.add("error");
                }
            }
        );
    }

    function renderGroupFrame(group) {
        group.rafId = null;

        const gridRect = group.gridEl.getBoundingClientRect();
        const gw = Math.round(gridRect.width);
        const gh = Math.round(gridRect.height);
        if (gw <= 0 || gh <= 0) return;

        if (group.width !== gw || group.height !== gh) {
            group.renderer.setSize(gw, gh, false);
            group.width = gw;
            group.height = gh;
            group.needsFullClear = true;
        }

        if (group.needsFullClear) {
            group.renderer.setScissorTest(false);
            group.renderer.setClearColor(0x000000, 0);
            group.renderer.clear(true, true, true);
            group.panes.forEach((p) => {
                p.needsRender = true;
            });
            group.needsFullClear = false;
        }

        let keepAnimating = false;

        for (const pane of group.panes) {
            if (!pane.visible || !pane.loaded) continue;

            const updated = pane.controls.update();
            if (pane.controls.autoRotate || updated || pane.needsRender) {
                const stageRect = pane.stageEl.getBoundingClientRect();
                const left = Math.round(stageRect.left - gridRect.left);
                const top = Math.round(stageRect.top - gridRect.top);
                const w = Math.round(stageRect.width);
                const h = Math.round(stageRect.height);
                const bottom = Math.round(gh - (top + h));

                if (w > 0 && h > 0) {
                    const aspect = w / h;
                    if (Math.abs(pane.camera.aspect - aspect) > 0.001) {
                        pane.camera.aspect = aspect;
                        pane.camera.updateProjectionMatrix();
                    }

                    group.renderer.setViewport(left, bottom, w, h);
                    group.renderer.setScissor(left, bottom, w, h);
                    group.renderer.setScissorTest(true);
                    group.renderer.setClearColor(0x000000, 0);
                    group.renderer.clear(true, true, true);
                    group.renderer.render(pane.scene, pane.camera);
                }

                pane.needsRender = false;
            }

            if (pane.controls.autoRotate || updated) {
                keepAnimating = true;
            }
        }

        if (keepAnimating) {
            group.rafId = requestAnimationFrame(() => renderGroupFrame(group));
        }
    }

    function scheduleGroup(group) {
        if (group.rafId === null) {
            group.rafId = requestAnimationFrame(() => renderGroupFrame(group));
        }
    }

    const loadObserver = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const pane = allPanes.find((p) => p.stageEl === entry.target);
                if (pane) {
                    loadPane(pane);
                    loadObserver.unobserve(entry.target);
                }
            }
        },
        { rootMargin: "320px 0px" }
    );

    const visibilityObserver = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                const pane = allPanes.find((p) => p.stageEl === entry.target);
                if (!pane) continue;
                pane.visible = entry.isIntersecting;
                if (pane.visible && pane.loaded) {
                    pane.needsRender = true;
                    scheduleGroup(pane.group);
                }
            }
        },
        { threshold: 0.02 }
    );

    for (const pane of allPanes) {
        loadObserver.observe(pane.stageEl);
        visibilityObserver.observe(pane.stageEl);
    }

    if ("ResizeObserver" in window) {
        const ro = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const group = groups.get(entry.target.dataset.viewerGrid);
                if (group) {
                    group.needsFullClear = true;
                    scheduleGroup(group);
                }
            }
        });
        groups.forEach((group) => ro.observe(group.gridEl));
    }

    document.querySelectorAll("[data-toggle-rotate]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const group = groups.get(btn.dataset.toggleRotate);
            if (!group) return;
            const nextState = !group.panes.some((p) => p.controls.autoRotate);

            group.panes.forEach((p) => {
                p.controls.autoRotate = nextState;
                p.needsRender = true;
            });
            btn.textContent = nextState ? "Pause rotation" : "Auto-rotate";
            btn.setAttribute("aria-pressed", String(nextState));
            scheduleGroup(group);
        });
    });

    document.querySelectorAll("[data-reset-view]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const group = groups.get(btn.dataset.resetView);
            if (!group) return;
            group.panes.forEach((p) => {
                if (!p.loaded) return;
                p.camera.position.copy(p.initialCamPos);
                p.controls.target.set(0, 0, 0);
                p.controls.update();
                p.needsRender = true;
            });
            scheduleGroup(group);
        });
    });
}

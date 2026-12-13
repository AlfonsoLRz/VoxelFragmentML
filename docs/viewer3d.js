import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const stages = Array.from(document.querySelectorAll(".viewer-stage[data-src]"));

if (stages.length > 0 && window.location.protocol !== "file:") {
    initThreeViewers(stages);
}

function initThreeViewers(stageEls) {
    const loader = new GLTFLoader();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
    });
    renderer.setPixelRatio(dpr);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    let rendererW = 0;
    let rendererH = 0;
    let rafId = null;

    const panes = stageEls.map((stageEl) => {
        const canvas = stageEl.querySelector("canvas.viewer-canvas");
        const statusEl = stageEl.querySelector(".viewer-status");
        const statusTextEl = stageEl.querySelector(".viewer-status-text");
        const ctx = canvas.getContext("2d");

        const scene = new THREE.Scene();

        // Studio 3-point lighting for crisp ceramic/voxel shading
        const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.35);
        scene.add(hemi);

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.65);
        keyLight.position.set(3, 5, 4);
        scene.add(keyLight);

        const fillLight = new THREE.DirectionalLight(0xe0e7ff, 0.75);
        fillLight.position.set(-4, -2, -3);
        scene.add(fillLight);

        const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 1000);
        const controls = new OrbitControls(camera, canvas);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.enablePan = false;
        controls.autoRotate = true;
        controls.autoRotateSpeed = 1.35;

        const pane = {
            stageEl,
            canvas,
            ctx,
            statusEl,
            statusTextEl,
            scene,
            camera,
            controls,
            src: stageEl.dataset.src,
            kind: stageEl.dataset.kind || "mesh",
            azimuthDeg: Number(stageEl.dataset.azimuth ?? 90),
            groupId: stageEl.dataset.group || "",
            visible: false,
            loading: false,
            loaded: false,
            needsRender: true,
            initialCamPos: new THREE.Vector3(0, 0, 3),
        };

        controls.addEventListener("change", () => {
            pane.needsRender = true;
            scheduleFrame();
        });

        controls.addEventListener("start", () => {
            pane.needsRender = true;
            scheduleFrame();
        });

        return pane;
    });

    function mergeSceneMeshes(root, isVoxel) {
        root.updateMatrixWorld(true);

        const meshGeoms = [];
        const pointObjects = [];
        let hasAnyColor = false;

        root.traverse((obj) => {
            if (obj.isMesh && obj.geometry) {
                const cloned = obj.geometry.clone();
                cloned.applyMatrix4(obj.matrixWorld);

                // Keep only common attributes so mergeGeometries never mismatches
                for (const attrName of Object.keys(cloned.attributes)) {
                    if (attrName !== "position" && attrName !== "color" && attrName !== "normal") {
                        cloned.deleteAttribute(attrName);
                    }
                }
                if (cloned.attributes.color) {
                    hasAnyColor = true;
                }
                meshGeoms.push(cloned);
            } else if (obj.isPoints && obj.geometry) {
                const cloned = obj.geometry.clone();
                cloned.applyMatrix4(obj.matrixWorld);
                pointObjects.push(cloned);
            }
        });

        const resultGroup = new THREE.Group();

        if (meshGeoms.length > 0) {
            const allIndexed = meshGeoms.every((g) => g.index !== null);
            const allHaveNormals = meshGeoms.every((g) => Boolean(g.attributes.normal));

            const normalized = meshGeoms.map((g) => {
                let geom = g;
                if (!allIndexed && geom.index !== null) {
                    geom = geom.toNonIndexed();
                }
                if (!allHaveNormals && geom.attributes.normal) {
                    geom.deleteAttribute("normal");
                }
                return geom;
            });

            const merged = mergeGeometries(normalized, false);
            normalized.forEach((g) => g.dispose());

            if (merged) {
                if (!isVoxel && !merged.attributes.normal) {
                    merged.computeVertexNormals();
                }
                const material = new THREE.MeshStandardMaterial({
                    vertexColors: hasAnyColor,
                    color: hasAnyColor ? 0xffffff : 0x64748b,
                    roughness: isVoxel ? 0.68 : 0.58,
                    metalness: 0.04,
                    flatShading: isVoxel,
                });
                const singleMesh = new THREE.Mesh(merged, material);
                resultGroup.add(singleMesh);
            }
        }

        if (pointObjects.length > 0) {
            const mergedPts = mergeGeometries(pointObjects, false);
            pointObjects.forEach((g) => g.dispose());
            if (mergedPts) {
                const hasColor = Boolean(mergedPts.attributes.color);
                const ptMat = new THREE.PointsMaterial({
                    size: 0.02,
                    sizeAttenuation: true,
                    vertexColors: hasColor,
                    color: hasColor ? 0xffffff : 0x1d4ed8,
                });
                const points = new THREE.Points(mergedPts, ptMat);
                resultGroup.add(points);
            }
        }

        return resultGroup;
    }

    function loadPane(pane) {
        if (pane.loading || pane.loaded) return;
        pane.loading = true;

        loader.load(
            pane.src,
            (gltf) => {
                const isVoxel = pane.kind === "voxel";
                const model = mergeSceneMeshes(gltf.scene, isVoxel);

                const box = new THREE.Box3().setFromObject(model);
                const center = box.getCenter(new THREE.Vector3());
                const size = box.getSize(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 1;

                model.position.sub(center);

                // Normalize point size relative to bounding size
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
                scheduleFrame();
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

    function renderPane(pane) {
        const w = pane.stageEl.clientWidth;
        const h = pane.stageEl.clientHeight;
        if (w <= 0 || h <= 0) return;

        if (rendererW !== w || rendererH !== h) {
            renderer.setSize(w, h, false);
            rendererW = w;
            rendererH = h;
        }

        const targetW = renderer.domElement.width;
        const targetH = renderer.domElement.height;
        if (pane.canvas.width !== targetW || pane.canvas.height !== targetH) {
            pane.canvas.width = targetW;
            pane.canvas.height = targetH;
        }

        const aspect = w / h;
        if (Math.abs(pane.camera.aspect - aspect) > 0.001) {
            pane.camera.aspect = aspect;
            pane.camera.updateProjectionMatrix();
        }

        renderer.render(pane.scene, pane.camera);
        pane.ctx.clearRect(0, 0, targetW, targetH);
        pane.ctx.drawImage(renderer.domElement, 0, 0);
        pane.needsRender = false;
    }

    function frame() {
        rafId = null;
        let keepAnimating = false;

        for (const pane of panes) {
            if (!pane.visible || !pane.loaded) continue;

            const updated = pane.controls.update();
            if (pane.controls.autoRotate || updated || pane.needsRender) {
                renderPane(pane);
            }
            if (pane.controls.autoRotate || updated) {
                keepAnimating = true;
            }
        }

        if (keepAnimating) {
            rafId = requestAnimationFrame(frame);
        }
    }

    function scheduleFrame() {
        if (rafId === null) {
            rafId = requestAnimationFrame(frame);
        }
    }

    // Lazy-load models near viewport and pause rendering when off-screen
    const loadObserver = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const pane = panes.find((p) => p.stageEl === entry.target);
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
            let anyVisible = false;
            for (const entry of entries) {
                const pane = panes.find((p) => p.stageEl === entry.target);
                if (!pane) continue;
                pane.visible = entry.isIntersecting;
                if (pane.visible) {
                    pane.needsRender = true;
                    anyVisible = true;
                }
            }
            if (anyVisible) {
                scheduleFrame();
            }
        },
        { threshold: 0.02 }
    );

    for (const pane of panes) {
        loadObserver.observe(pane.stageEl);
        visibilityObserver.observe(pane.stageEl);
    }

    // Resize observer to re-render crisply when layout changes
    if ("ResizeObserver" in window) {
        const ro = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const pane = panes.find((p) => p.stageEl === entry.target);
                if (pane && pane.loaded) {
                    pane.needsRender = true;
                }
            }
            scheduleFrame();
        });
        panes.forEach((p) => ro.observe(p.stageEl));
    }

    // Wire up per-vessel Pause/Rotate and Reset buttons
    document.querySelectorAll("[data-toggle-rotate]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const groupId = btn.dataset.toggleRotate;
            const groupPanes = panes.filter((p) => p.groupId === groupId);
            const nextState = !groupPanes.some((p) => p.controls.autoRotate);

            groupPanes.forEach((p) => {
                p.controls.autoRotate = nextState;
                p.needsRender = true;
            });
            btn.textContent = nextState ? "Pause rotation" : "Auto-rotate";
            btn.setAttribute("aria-pressed", String(nextState));
            scheduleFrame();
        });
    });

    document.querySelectorAll("[data-reset-view]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const groupId = btn.dataset.resetView;
            panes
                .filter((p) => p.groupId === groupId && p.loaded)
                .forEach((p) => {
                    p.camera.position.copy(p.initialCamPos);
                    p.controls.target.set(0, 0, 0);
                    p.controls.update();
                    p.needsRender = true;
                });
            scheduleFrame();
        });
    });
}

<script lang="ts">
  import { tr } from "../lib/i18n";
  import { onMount } from "svelte";
  import type * as T from "three";
  import { app } from "../lib/state.svelte";
  import type { Block, Floor, Opening, Wall } from "../lib/house3d";
  import { deg, thermal } from "../lib/format";
  import { go } from "../lib/router.svelte";

  let host: HTMLDivElement;
  let cut = $state(true); // murs coupés à hauteur d'appui pour voir dedans
  let ready = $state(false);
  let failed = $state<string | null>(null);

  type Label = { id: string; x: number; y: number; z: number; title: string; sub: string; color: string; kind: "room" | "trv"; room?: string; visible: boolean; sx: number; sy: number };
  let labels = $state<Label[]>([]);

  let { plan }: { plan: Floor } = $props();
  // Le plan est chargé une fois, avant d'ouvrir la vue : il ne change pas ensuite.
  // svelte-ignore state_referenced_locally
  const floorPlan = plan;
  const H = floorPlan.height;
  const CUT = 1.15;

  const roomOf = (id: string) => app.home?.rooms.find((r) => r.id === id) ?? null;
  const deviceOf = (id: string) => app.devices.find((d) => d.id === id) ?? null;

  /** « rgb(r g b / a) » → [0..1]. */
  function rgb(s: string): [number, number, number] {
    const m = s.match(/(\d+)\s+(\d+)\s+(\d+)/);
    return m ? [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255] : [0.6, 0.62, 0.66];
  }

  // Ce que la boucle de rendu doit pouvoir rafraîchir
  let api: { recolor: () => void; rebuildWalls: () => void } | null = null;

  function makeLabels(): Label[] {
    const out: Label[] = [];
    for (const z of floorPlan.zones) {
      if (!z.label) continue;
      const r = roomOf(z.room);
      out.push({ id: `z-${z.name}`, x: z.label[0], y: 0.05, z: -z.label[1], title: z.name, sub: r?.temperature != null ? `${deg(r.temperature)}${r.setpoint != null ? tr(" · consigne {setpoint}", { setpoint: deg(r.setpoint, 0) }) : ""}` : tr("pas de mesure"), color: thermal(r?.temperature), kind: "room", room: z.room, visible: true, sx: 0, sy: 0 });
    }
    for (const b of floorPlan.blocks) {
      if (b.kind !== "radiator" || !b.device) continue;
      const d = deviceOf(b.device);
      const sp = d?.readings?.setpoint;
      const [x0, y0, x1, y1, , h1] = b.box;
      out.push({ id: `r-${b.device}`, x: (x0 + x1) / 2, y: h1 + 0.25, z: -(y0 + y1) / 2, title: typeof sp === "number" ? tr("Tête {sp}", { sp: deg(sp, 0) }) : tr("Tête"), sub: d?.name ?? b.device, color: typeof sp === "number" ? thermal(sp) : "var(--ink-3)", kind: "trv", visible: true, sx: 0, sy: 0 });
    }
    return out;
  }

  $effect(() => {
    // Relit les pièces et les têtes à chaque mise à jour du flux
    void app.home;
    void app.devices;
    labels = makeLabels();
    api?.recolor();
  });

  $effect(() => {
    void cut;
    api?.rebuildWalls();
  });

  onMount(() => {
    let stop = false;
    let cleanup = () => {};
    (async () => {
      try {
        const THREE = await import("three");
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        if (stop) return;

        const dark = document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
        const target = new THREE.Vector3(3.1, 0.4, -2.9);
        const view = new THREE.Vector3(6.4, 9.1, 7.1);
        let touched = false;
        /** Recule la caméra sur un écran étroit pour que toute la maison tienne. */
        const fit = () => {
          const k = 0.82 * Math.pow(Math.max(1, 1.25 / Math.max(0.4, camera.aspect)), 0.8);
          camera.position.copy(target).addScaledVector(view, k);
        };
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.target.copy(target);
        controls.addEventListener("start", () => (touched = true));
        controls.enableDamping = true;
        controls.maxPolarAngle = 1.48;
        controls.minDistance = 3;
        controls.maxDistance = 30;

        scene.add(new THREE.HemisphereLight(0xffffff, dark ? 0x30363f : 0xb9c2cc, dark ? 1.4 : 1.9));
        const sun = new THREE.DirectionalLight(0xfff4e6, dark ? 1.3 : 1.7);
        sun.position.set(-4, 12, 6);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8 });
        sun.target.position.set(3, 0, -3);
        scene.add(sun, sun.target);

        // Terrain autour
        const ground = new THREE.Mesh(new THREE.CircleGeometry(14, 64), new THREE.MeshStandardMaterial({ color: dark ? 0x1b232d : 0xe3e8ee, roughness: 1 }));
        ground.rotation.x = -Math.PI / 2;
        ground.position.set(3.1, -0.02, -3.2);
        ground.receiveShadow = true;
        scene.add(ground);

        const mat = (color: number | string, extra: Partial<T.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...extra });
        const wallExt = mat(dark ? 0xd9d4ca : 0xf3eee6);
        const wallInt = mat(dark ? 0xcfcac1 : 0xfaf7f1);
        const top = mat(dark ? 0x59626e : 0x9aa4b0);
        const glass = new THREE.MeshPhysicalMaterial({ color: 0x9fd2ff, transparent: true, opacity: 0.35, roughness: 0.05, metalness: 0 });
        const frame = mat(0xffffff, { roughness: 0.5 });
        const doorWood = mat(0x5a2e1c, { roughness: 0.6 });
        const doorBlue = mat(0x5a6f8f, { roughness: 0.6 });
        const blockMat: Record<Block["kind"], T.Material> = {
          chimney: mat(0xb8673f),
          beam: mat(0xcfb48a),
          column: mat(0xe9e4da),
          radiator: mat(0xffffff, { roughness: 0.35 }),
          step: mat(0x8f918f),
        };

        const P = (x: number, y: number) => new THREE.Vector3(x, 0, -y);

        /** Boîte posée le long d'un mur, de s0 à s1, entre h0 et h1. */
        function wallBox(w: Wall, s0: number, s1: number, h0: number, h1: number, m: T.Material, inset = 0, depth?: number): T.Mesh {
          const [ax, ay] = w.a;
          const [bx, by] = w.b;
          const len = Math.hypot(bx - ax, by - ay);
          const ux = (bx - ax) / len;
          const uy = (by - ay) / len;
          const [nx, ny] = w.out === "left" ? [-uy, ux] : [uy, -ux];
          const t = depth ?? w.thick;
          const off = inset + t / 2;
          const cx = ax + ux * (s0 + s1) / 2 + nx * (depth != null ? w.thick / 2 : off);
          const cy = ay + uy * (s0 + s1) / 2 + ny * (depth != null ? w.thick / 2 : off);
          const g = new THREE.BoxGeometry(s1 - s0, h1 - h0, t);
          const mesh = new THREE.Mesh(g, m);
          mesh.position.copy(P(cx, cy)).setY((h0 + h1) / 2);
          mesh.rotation.y = Math.atan2(uy, ux);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          return mesh;
        }

        const walls = new THREE.Group();
        scene.add(walls);
        function buildWalls() {
          walls.traverse((o) => (o as T.Mesh).geometry?.dispose());
          walls.clear();
          const hTop = cut ? CUT : H;
          for (const w of floorPlan.walls) {
            const len = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
            const m = w.exterior ? wallExt : wallInt;
            const ops = [...(w.openings ?? [])].sort((a, b) => a.from - b.from);
            let s = 0;
            const solid = (s0: number, s1: number, h0: number, h1: number) => {
              const hh = Math.min(h1, hTop);
              if (s1 - s0 > 0.005 && hh - h0 > 0.005) {
                walls.add(wallBox(w, s0, s1, h0, hh, m));
                // Arase du mur coupé, plus foncée, pour lire le plan d'en haut
                if (cut && hh === hTop) walls.add(wallBox(w, s0, s1, hh, hh + 0.012, top));
              }
            };
            for (const o of ops) {
              solid(s, o.from, 0, H);
              if (o.sill > 0) solid(o.from, o.to, 0, o.sill);
              if (o.top < H) solid(o.from, o.to, o.top, H);
              fill(w, o, hTop);
              s = o.to;
            }
            solid(s, len, 0, H);
          }
        }

        /** Vitrage, portes. */
        function fill(w: Wall, o: Opening, hTop: number) {
          const h1 = Math.min(o.top, hTop);
          if (h1 <= o.sill + 0.01) return;
          if (o.kind === "window" || o.kind === "french") {
            walls.add(wallBox(w, o.from, o.to, o.sill, h1, glass, 0, 0.03));
            walls.add(wallBox(w, o.from, o.to, o.sill, o.sill + 0.05, frame, 0, w.thick * 0.6));
            if (o.kind === "french") walls.add(wallBox(w, (o.from + o.to) / 2 - 0.03, (o.from + o.to) / 2 + 0.03, o.sill, h1, frame, 0, 0.06));
          } else if (o.kind === "front") {
            walls.add(wallBox(w, o.from, o.to, 0, h1, doorWood, 0, 0.05));
          } else if (o.kind === "door") {
            walls.add(wallBox(w, o.from, o.to, 0, h1, doorBlue, 0, 0.04));
          }
        }
        buildWalls();

        // Sols, teintés par la température de la pièce
        const floors: Array<{ mesh: T.Mesh; room: string; base: [number, number, number] }> = [];
        const baseOf = { lino: [0.72, 0.58, 0.45], parquet: [0.66, 0.5, 0.36], "parquet-dark": [0.36, 0.25, 0.2] } as const;
        for (const z of floorPlan.zones) {
          const shape = new THREE.Shape(z.poly.map(([x, y]) => new THREE.Vector2(x, y)));
          const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat(0xffffff, { roughness: 0.9 }));
          m.rotation.x = -Math.PI / 2;
          m.position.y = 0.002;
          m.receiveShadow = true;
          m.userData.room = z.room;
          scene.add(m);
          floors.push({ mesh: m, room: z.room, base: [...baseOf[z.floor]] as [number, number, number] });
        }

        // Radiateurs, poutre, cheminée, escalier
        const trvs: Array<{ mesh: T.Mesh; device: string }> = [];
        const blocks = new THREE.Group();
        scene.add(blocks);
        function buildBlocks() {
          blocks.traverse((o) => (o as T.Mesh).geometry?.dispose());
          blocks.clear();
          trvs.length = 0;
          for (const b of floorPlan.blocks) {
            const [x0, y0, x1, y1, h0, h1raw] = b.box;
            const h1 = cut && b.kind !== "step" ? Math.min(h1raw, CUT) : h1raw;
            if (h1 - h0 < 0.01) continue; // la poutre disparaît quand on coupe les murs
            const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, h1 - h0, y1 - y0), blockMat[b.kind]);
            m.position.set((x0 + x1) / 2, (h0 + h1) / 2, -(y0 + y1) / 2);
            m.castShadow = true;
            m.receiveShadow = true;
            blocks.add(m);
            if (b.kind === "radiator" && b.device) {
              const head = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.1, 20), mat(0xffffff));
              const alongX = x1 - x0 > y1 - y0;
              head.position.set(alongX ? x1 + 0.06 : (x0 + x1) / 2, h0 + 0.12, alongX ? -(y0 + y1) / 2 : -(y1 + 0.06));
              if (alongX) head.rotation.z = Math.PI / 2;
              else head.rotation.x = Math.PI / 2;
              blocks.add(head);
              trvs.push({ mesh: head, device: b.device });
            }
          }
        }
        buildBlocks();

        function recolor() {
          for (const f of floors) {
            const r = roomOf(f.room);
            const [tr, tg, tb] = rgb(thermal(r?.temperature));
            const k = r?.temperature != null ? 0.4 : 0.1;
            (f.mesh.material as T.MeshStandardMaterial).color.setRGB(f.base[0] * (1 - k) + tr * k, f.base[1] * (1 - k) + tg * k, f.base[2] * (1 - k) + tb * k, THREE.SRGBColorSpace);
          }
          for (const t of trvs) {
            const sp = deviceOf(t.device)?.readings?.setpoint;
            const c = typeof sp === "number" ? rgb(thermal(sp)) : [0.95, 0.95, 0.95];
            (t.mesh.material as T.MeshStandardMaterial).color.setRGB(c[0]!, c[1]!, c[2]!, THREE.SRGBColorSpace);
          }
        }
        recolor();
        api = {
          recolor,
          rebuildWalls: () => {
            buildWalls();
            buildBlocks();
            recolor();
          },
        };

        // Clic sur un sol → fiche de la pièce
        const ray = new THREE.Raycaster();
        let down: [number, number] | null = null;
        const el = renderer.domElement;
        const pick = (e: PointerEvent) => {
          const r = el.getBoundingClientRect();
          ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
          const hit = ray.intersectObjects(floors.map((f) => f.mesh))[0];
          return (hit?.object.userData.room as string | undefined) ?? null;
        };
        el.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
        el.addEventListener("pointerup", (e) => {
          if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
            const room = pick(e);
            if (room) go(`/pieces/${room}`);
          }
          down = null;
        });
        el.addEventListener("pointermove", (e) => {
          if (e.buttons) return;
          el.style.cursor = pick(e) ? "pointer" : "grab";
        });

        const resize = () => {
          const w = host.clientWidth;
          const h = host.clientHeight;
          renderer.setSize(w, h, false);
          camera.aspect = w / Math.max(1, h);
          camera.updateProjectionMatrix();
          if (!touched) fit();
        };
        const ro = new ResizeObserver(resize);
        ro.observe(host);
        resize();

        const tmp = new THREE.Vector3();
        let raf = 0;
        const loop = () => {
          raf = requestAnimationFrame(loop);
          controls.update();
          renderer.render(scene, camera);
          const w = host.clientWidth;
          const h = host.clientHeight;
          for (const l of labels) {
            tmp.set(l.x, l.y, l.z).project(camera);
            l.visible = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
            l.sx = ((tmp.x + 1) / 2) * w;
            l.sy = ((1 - tmp.y) / 2) * h;
          }
        };
        loop();
        ready = true;

        cleanup = () => {
          cancelAnimationFrame(raf);
          ro.disconnect();
          controls.dispose();
          scene.traverse((o) => {
            const m = o as T.Mesh;
            m.geometry?.dispose();
          });
          renderer.dispose();
          renderer.domElement.remove();
          api = null;
        };
      } catch (e) {
        failed = (e as Error).message;
      }
    })();
    return () => {
      stop = true;
      cleanup();
    };
  });
</script>

<header class="head">
  <h1>{tr("Maison en 3D")}</h1>
  <div class="seg" role="group" aria-label={tr("Murs")}>
    <button class:on={cut} aria-pressed={cut} onclick={() => (cut = true)}>{tr("Murs coupés")}</button>
    <button class:on={!cut} aria-pressed={!cut} onclick={() => (cut = false)}>{tr("Murs entiers")}</button>
  </div>
</header>

<section class="stage panel">
  <div class="view" bind:this={host}></div>
  {#if ready}
    {#each labels as l (l.id)}
      {#if l.visible}
        {#if l.kind === "room"}
          <button class="tag room" style:left="{l.sx}px" style:top="{l.sy}px" style:--c={l.color} onclick={() => l.room && go(`/pieces/${l.room}`)}>
            <b>{l.title}</b><span>{l.sub}</span>
          </button>
        {:else}
          <span class="tag trv" style:left="{l.sx}px" style:top="{l.sy}px" style:--c={l.color} title={l.sub}>{l.title}</span>
        {/if}
      {/if}
    {/each}
  {:else if failed}
    <p class="muted msg">{tr("La 3D ne s'affiche pas sur cet appareil ({failed}).", { failed })}</p>
  {:else}
    <p class="muted msg">{tr("Construction de la maison…")}</p>
  {/if}
  <p class="hint">{tr("Glisser pour tourner · molette ou pincer pour zoomer · toucher une pièce pour l'ouvrir")}</p>
</section>

<section class="panel notes">
  <h2>{tr("{name} : les cotes", { name: floorPlan.name })}</h2>
  <p class="muted">{tr("Relevé à partir des photos et des croquis. Seule la largeur de la cuisine est mesurée ; le reste est à vérifier au mètre.")}</p>
  <ul>
    {#each floorPlan.notes as n (n.what)}
      <li><span>{n.what}</span><b class="num">{n.value}</b><em class="src {n.source}">{n.source === "mesure" ? tr("mesuré") : n.source === "photo" ? "photo" : tr("croquis")}</em></li>
    {/each}
  </ul>
</section>

<style>
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .head {
    flex-wrap: wrap;
  }
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 999px;
    background: var(--bg-2);
    border: 1px solid var(--line);
  }
  .seg button {
    border: 0;
    background: none;
    color: var(--ink-2);
    border-radius: 999px;
    padding: 6px 14px;
    font: 600 13px var(--body);
    cursor: pointer;
  }
  .seg button.on {
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
  .stage {
    position: relative;
    height: min(72vh, 720px);
    min-height: 380px;
    padding: 0;
    overflow: hidden;
  }
  .view {
    position: absolute;
    inset: 0;
  }
  .view :global(canvas) {
    width: 100% !important;
    height: 100% !important;
    display: block;
    touch-action: none;
  }
  .msg {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
  }
  .tag {
    position: absolute;
    transform: translate(-50%, -50%);
    pointer-events: auto;
    white-space: nowrap;
  }
  .tag.room {
    display: grid;
    gap: 1px;
    text-align: center;
    border: 0;
    background: color-mix(in srgb, var(--panel) 88%, transparent);
    backdrop-filter: blur(6px);
    border-radius: 12px;
    padding: 6px 12px;
    box-shadow: var(--shadow-2);
    border-top: 3px solid var(--c);
    cursor: pointer;
    font-family: var(--body);
    color: var(--ink);
  }
  .tag.room b {
    font: 700 14px var(--display);
  }
  .tag.room span {
    font-size: 12px;
    color: var(--ink-2);
  }
  .tag.trv {
    font: 700 11px var(--body);
    color: #fff;
    background: var(--c);
    padding: 2px 8px;
    border-radius: 999px;
    box-shadow: var(--shadow-1);
    pointer-events: none;
  }
  .hint {
    position: absolute;
    left: 12px;
    bottom: 10px;
    margin: 0;
    font-size: 12px;
    color: var(--ink-3);
    pointer-events: none;
  }
  .notes {
    margin-top: 16px;
    padding: 18px 20px;
  }
  .notes p {
    margin: 0;
  }
  .notes h2 {
    margin: 0 0 4px;
    font: 700 16px var(--display);
  }
  .notes ul {
    list-style: none;
    margin: 12px 0 0;
    padding: 0;
    display: grid;
    gap: 6px;
  }
  .notes li {
    display: grid;
    grid-template-columns: 1fr auto 72px;
    gap: 12px;
    align-items: baseline;
    font-size: 14px;
    padding: 6px 0;
    border-bottom: 1px solid var(--line);
  }
  .notes li:last-child {
    border-bottom: 0;
  }
  .src {
    font-style: normal;
    font-size: 11px;
    font-weight: 700;
    text-align: center;
    border-radius: 999px;
    padding: 2px 6px;
    background: var(--bg-2);
    color: var(--ink-2);
  }
  .src.mesure {
    background: var(--moss-soft);
    color: var(--moss);
  }
  @media (max-width: 640px) {
    .head {
      padding-right: 44px;
    }
    .stage {
      height: 60vh;
    }
    .tag.room {
      padding: 4px 9px;
    }
    .tag.room b {
      font-size: 12px;
    }
    .tag.room span {
      font-size: 10.5px;
    }
    .tag.trv {
      font-size: 10px;
      padding: 1px 6px;
    }
    .notes {
      padding: 14px 16px;
    }
    .notes li {
      grid-template-columns: 1fr auto;
    }
    .notes .src {
      display: none;
    }
  }
</style>

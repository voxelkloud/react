import type { NodeDecompress } from "@voxelkloud/core";
import { createPointCloudView } from "@voxelkloud/view";
import type {
  ColorMode,
  EdlOptions,
  LodOptions,
  PointCloudView,
  PointMaterialOptions,
  QualityLevel,
  ViewStats,
} from "@voxelkloud/view";
import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import type { Quaternion, Vector3 } from "three";
import { usePointClouds } from "./use-point-cloud.js";
import type { PointCloudsStatus, PointCloudStatus } from "./use-point-cloud.js";

export interface PointCloudViewerProps {
  /**
   * Directory URL or `metadata.json` URL. Both are accepted.
   *
   * An ARRAY opens several clouds into one view — the tiles of a survey, or two
   * epochs of the same site. They share a scene origin (the first one's) and one
   * camera, and the view frames the union rather than the first.
   */
  readonly url: string | readonly string[];
  readonly className?: string;
  readonly style?: CSSProperties;
  /** LOD policy. `targetScreenError` is the primary quality control. */
  readonly lod?: LodOptions;
  /**
   * Colour mode. Defaults to the cloud's own RGB when it has any, and to an
   * elevation ramp when it does not — LAS point format 1 carries intensity and
   * classification and no colour, which is most 3DEP lidar.
   *
   * Live, like `material`: changing either rebuilds the renderer and keeps the
   * camera where it was.
   */
  readonly colorMode?: ColorMode;
  readonly material?: PointMaterialOptions;
  /**
   * Eye-dome lighting. Omitted means off.
   *
   * Whether the pass EXISTS is fixed when the view is built, so switching
   * between `undefined` and an object rebuilds the renderer. Changing the
   * numbers inside it does not — those are uniform writes.
   */
  readonly edl?: EdlOptions;
  /** Needed for BROTLI clouds; no browser exposes a brotli decoder to JS. */
  readonly decompress?: NodeDecompress;
  /**
   * Show only the points captured in a GPS-time window, per cloud URL:
   * `{ [url]: [start, end] }`, in the file's own time units. A COPC carrying a
   * temporal index never fetches the nodes outside the window. Changing it
   * loads the cloud again.
   */
  readonly timeWindows?: Readonly<Record<string, readonly [number, number]>>;
  /** `"arena"` (default) batches nodes into slabs; `"per-node"` is the fallback. */
  readonly sinkMode?: "arena" | "per-node";
  /**
   * Automatic quality. `"auto"` by default when no `lod` is given.
   *
   * A LIVE prop, like `lod`: changing it moves the viewer without remounting,
   * so a quality menu does not cost the user their camera and their streamed
   * nodes every time they touch it.
   */
  readonly quality?: "auto" | QualityLevel["name"] | number | false;
  /** Fires whenever the rung changes, including the first time it is set. */
  readonly onQuality?: (level: QualityLevel, index: number, auto: boolean) => void;
  /** Attach `three/addons` OrbitControls. Default `true`. */
  readonly controls?: boolean;
  /**
   * Called once per animation frame with the LIVE stats object, whether or not
   * that frame had anything new to draw.
   */
  readonly onStats?: (stats: ViewStats) => void;
  /**
   * Called once the view exists, for imperative escape hatches. A still picture
   * is not redrawn: after changing something the view only draws, such as a
   * model you animate in its scene, call `view.invalidate()`.
   */
  readonly onReady?: (view: PointCloudView) => void;
  /** Called when a cloud fails to load, or the renderer fails to start. */
  readonly onError?: (error: unknown) => void;
  /** Rendered while loading or on failure. Receives the raw status. */
  readonly renderOverlay?: (status: PointCloudStatus) => React.ReactNode;
}

interface CameraPose {
  readonly cloud: PointCloudsStatus;
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  readonly target: Vector3 | undefined;
}

/**
 * A point cloud in a canvas.
 *
 * Deliberately thin: everything below it is `@voxelkloud/view`, which knows
 * nothing about React, so the same viewer drives a Vue or vanilla host without
 * a second implementation. This owns exactly the things React should own — the
 * canvas element, the effect lifecycle, and turning props into idempotent
 * setter calls.
 */
export function PointCloudViewer({
  url,
  className,
  style,
  lod,
  colorMode,
  material,
  edl,
  decompress,
  timeWindows,
  sinkMode,
  quality,
  controls = true,
  onStats,
  onQuality,
  onReady,
  onError,
  renderOverlay,
}: PointCloudViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<PointCloudView | undefined>(undefined);
  const [failure, setFailure] = useState<unknown>(undefined);
  // Where the camera was when a rebuild took the view down. Only for the SAME
  // clouds: a new one is framed from scratch.
  const poseRef = useRef<CameraPose | undefined>(undefined);
  // Uma string é o caso de uma nuvem, que continua a ser a esmagadora maioria;
  // a lista é o mesmo caminho com mais entradas, e não um segundo componente.
  const urls = typeof url === "string" ? [url] : url;
  const cloud = usePointClouds(urls, {
    ...(decompress !== undefined ? { decompress } : {}),
    ...(timeWindows !== undefined ? { timeWindows } : {}),
  });

  // Callbacks through refs: a caller passing an inline arrow must not tear the
  // renderer down and rebuild it on every parent render.
  const cbs = useRef({ onStats, onReady, onError, onQuality });
  cbs.current = { onStats, onReady, onError, onQuality };

  useEffect(() => {
    if (cloud.kind === "error") cbs.current.onError?.(cloud.error);
  }, [cloud]);

  // By value: which shader the points draw with is fixed when the view is
  // built, and a fresh object literal per render must not rebuild it.
  const materialKey = JSON.stringify([colorMode, material]);

  useEffect(() => {
    setFailure(undefined);
    const canvas = canvasRef.current;
    if (canvas === null || cloud.kind !== "ready") return;

    let cancelled = false;
    let raf = 0;
    let disposeControls: (() => void) | undefined;
    let view: PointCloudView | undefined;
    let tickControls: (() => void) | undefined;
    let target: { clone(): Vector3 } | undefined;
    // While `init` is running the view has no GPU objects to release yet, so
    // disposing it then would leak the ones it is about to create.
    let initialising = false;

    (async () => {
      try {
        // TODAS têm de ter cor para o modo RGB valer. O material é do VIEW e
        // não da nuvem, logo um conjunto misto pintaria de preto as que não
        // têm — a rampa de elevação é a escolha que serve as duas.
        const hasColor = cloud.clouds.every((c) =>
          c.source.attributes.some((a) => a.role === "color"),
        );
        view = createPointCloudView({
          canvas,
          ...(lod !== undefined ? { lod } : {}),
          ...(decompress !== undefined ? { decompress } : {}),
          ...(sinkMode !== undefined ? { sinkMode } : {}),
          ...(quality !== undefined ? { quality } : {}),
          ...(edl !== undefined ? { edl } : {}),
          // Through the ref, so a host that re-renders on every stat does not
          // rebuild the view: the option is read once at construction and the
          // ref is always current by then.
          onQualityChange: (level, index, auto) =>
            cbs.current.onQuality?.(level, index, auto),
          material: {
            ...(hasColor ? {} : { colorMode: { kind: "elevation" as const } }),
            ...(colorMode !== undefined ? { colorMode } : {}),
            ...material,
          },
        });
        initialising = true;
        try {
          await view.init();
        } finally {
          initialising = false;
          if (cancelled) view.dispose();
        }
        if (cancelled) return;
        viewRef.current = view;
        for (const c of cloud.clouds) view.addCloud(c.source, c.hierarchy, c.openPoints);
        view.frameClouds();
        const pose = poseRef.current?.cloud === cloud ? poseRef.current : undefined;
        if (pose !== undefined) {
          view.camera.position.copy(pose.position);
          view.camera.quaternion.copy(pose.quaternion);
        }

        const resize = () => {
          const r = canvas.getBoundingClientRect();
          view?.setSize(
            Math.max(r.width, 1),
            Math.max(r.height, 1),
            Math.min(globalThis.devicePixelRatio ?? 1, 2),
          );
        };
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        disposeControls = () => observer.disconnect();

        if (controls) {
          // Lazily imported so the core module graph never pulls examples/jsm.
          const { OrbitControls } = await import(
            "three/addons/controls/OrbitControls.js"
          );
          if (cancelled) return;
          const c = new OrbitControls(view.camera, canvas);
          c.enableDamping = true;
          c.dampingFactor = 0.08;
          c.zoomToCursor = true;
          c.target.copy(pose?.target ?? view.targetForClouds());
          c.update();
          target = c.target;
          const prev = disposeControls;
          disposeControls = () => {
            prev?.();
            c.dispose();
          };
          tickControls = () => c.update();
        }

        cbs.current.onReady?.(view);

        const tick = () => {
          raf = requestAnimationFrame(tick);
          tickControls?.();
          // Draws only when the picture would change.
          view?.renderIfNeeded();
          if (view !== undefined) cbs.current.onStats?.(view.stats);
        };
        raf = requestAnimationFrame(tick);
      } catch (error) {
        if (cancelled) return;
        setFailure(error);
        cbs.current.onError?.(error);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (viewRef.current !== undefined) {
        const { camera } = viewRef.current;
        poseRef.current = {
          cloud,
          position: camera.position.clone(),
          quaternion: camera.quaternion.clone(),
          target: target?.clone(),
        };
      }
      disposeControls?.();
      if (!initialising) view?.dispose();
      viewRef.current = undefined;
    };
    // `lod`, `quality` and the EDL numbers are applied through setters below
    // rather than by rebuilding, so they are deliberately not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloud, controls, sinkMode, edl === undefined, materialKey]);

  // Idempotent setters, so changing a quality knob does not tear down the GPU.
  // The deprecated alias is read here too, so a caller still passing
  // `targetPixelSpacing` keeps a LIVE knob rather than one that only applies at
  // mount. Resolution order matches `resolveLodOptions`.
  const targetError = lod?.targetScreenError ?? lod?.targetPixelSpacing;
  useEffect(() => {
    if (targetError !== undefined) {
      viewRef.current?.setTargetScreenError(targetError);
    }
  }, [targetError]);

  useEffect(() => {
    if (lod?.pointBudget !== undefined) {
      viewRef.current?.setPointBudget(lod.pointBudget);
    }
  }, [lod?.pointBudget]);

  useEffect(() => {
    if (edl !== undefined) viewRef.current?.setEdl(edl);
  }, [edl?.strength, edl?.radius, edl?.opacity]);

  // `false` is not a value the view can be SET to — turning the ladder off
  // once it is running just means nobody moves it again — so it is honoured at
  // construction and ignored here.
  useEffect(() => {
    if (quality !== undefined && quality !== false) {
      viewRef.current?.setQuality(quality);
    }
  }, [quality]);

  const status: PointCloudStatus =
    failure !== undefined
      ? { kind: "error", error: failure }
      : // O overlay continua a receber a forma SINGULAR: quem o desenha olha
        // para idle/loading/error, e mudar a assinatura por causa do plural
        // partiria todos os chamadores por um campo que nenhum lê. Pronto com
        // várias nuvens, entrega a primeira — a âncora da cena.
        // Sem nuvem nenhuma (uma cena só de modelo) não há uma primeira para
        // entregar: para o overlay é como se nada estivesse a carregar.
        cloud.kind === "ready" && cloud.clouds.length > 0
        ? {
            kind: "ready",
            source: cloud.clouds[0]!.source,
            hierarchy: cloud.clouds[0]!.hierarchy,
            openPoints: cloud.clouds[0]!.openPoints,
          }
        : cloud.kind === "ready"
          ? { kind: "idle" }
          : cloud;

  return (
    <div
      className={className}
      style={{ position: "relative", ...style }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block" }}
      />
      {status.kind !== "ready" && renderOverlay?.(status)}
    </div>
  );
}

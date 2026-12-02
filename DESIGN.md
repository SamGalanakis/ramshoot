# Ramshoot — Canonical Architecture Specification

**Status:** Locked `/wholehog` Architecture (Sam, 2026-12-01/02)  
**Target:** 254-player, 60–120 Hz destructible-voxel desktop FPS (macOS Apple Silicon + Linux x86-64/ARM64)  
**Language & Runtime:** Pure Hirsel simulation, voxel kernel, physics, netcode, and Fleet control plane; minimal native C99/ObjC presentation/GPU/audio bridge (`hgfx_*` + Opus/CoreAudio/PipeWire) on the desktop client only.  
**Synthesized Authorities:**
- `PROSPECT-NETCODE.md` (GNS, ioq3, Yojimbo, Lightyear)
- `PROSPECT-VOXEL-GFX.md` (Binary Greedy Meshing, Niagara, Veloren, Luanti)
- `PROSPECT-DIRECT-METAL-VULKAN.md` (Direct Metal 3 + Direct Vulkan 1.3 + Cocoa/Wayland shims + Slang + `6379` L1/L2/L2b/FFI-5 allowlists)
- `MOONSHOT-ALGOS.md` (2020–2026 frontier audit: `A1`–`A8` adopted, `P1`–`P9` prototype gates, `R` rejected)

---

## 1. Non-Negotiable Architectural Rulings

| Domain | Locked Ruling | Explicitly Rejected |
|---|---|---|
| **GPU & Windowing** | **Direct Cocoa + Metal 3** (macOS Apple Silicon) and **Direct Wayland + Vulkan 1.3** (Linux) behind one **27-symbol C99 `hgfx_*` FFI-5 bridge** (zero callbacks into Hirsel, `L2` pinned main thread, `L2b` archive-owned input/audio threads). | `SDL_gpu`, `SDL3`, MoltenVK, `libdecor`, `dlopen` in foreign archives, `.note.dlopen`. |
| **World Geometry** | **Hybrid:** coarse `0.25–0.5 m` destructible voxel structures (`32³` chunks, `L0`/`L1`/`L2` OR-mip + `A1` AND-mip, `A3` 15-bit face-pair air connectivity, `A2` 16-bit `(brick, component)` depth-bounded Even–Shiloach support forest) + **crisp low-poly instanced meshes** for soldiers, weapons, and vehicles. | `62³` non-pow2 chunks, 6-bit `solid_sides`, voxel-only characters, HDT/Euler-tour dynamic trees, precomputed PVS. |
| **Rendering** | **Forward shading + 4× MSAA + Metal memoryless attachments (`A5`)**, reverse-Z, compute frustum/Hi-Z cull + 8-byte `Quad8` vertex pulling in a 4 KiB page pool, **plain `nextDrawable` + in-engine empty-queue pacer + late-latched view buffer (`A6`)**, build-time **Slang (`slangc`)** shaders (`.spv` + `.metallib`). | TAA / temporal upscaling, deferred G-buffer, Mesh/Task shaders, `CAMetalDisplayLink`, Radiance Cascades, Frame Warp, runtime shader compilation. |
| **Netcode** | Pure Hirsel over `host.udp_*` + `packet.Sealer`/`Opener`, hard `≤ 1,200 B` UDP MTU, `576 kbit/s` (`72 KB/s`) steady downlink cap/client, **Fable `P3` 16-enemy per-tick duel set** + priority accumulator + per-entity schedule-derived interpolation delay, **`A7` `(symbol, model)` `bitpack`**, **`P1` 30 Hz enemy-only bit-lane Fog-of-War**, per-(viewer, entity) acked baselines, `180 ms` anti-lag-switch hitbox rewind cap. | Whole-frame delta fallback (`oldframe = NULL`), static-priority unreliable discard, adaptive cross-packet entropy coders, dictionary packet compression, sub-tick movement. |
| **Physics** | **Kinematic swept-capsule infantry** against the voxel pyramid + hierarchical integer/deterministic DDA ballistics + **`A4` Soft Step deterministic rigid-body solver** (4 substeps, position-delta formulation) in pure Hirsel for vehicles and detached building islands. | XPBD, AVBD, external C++/Rust physics engines (Jolt/Rapier/Box2D via FFI — would destroy server replay). |
| **Audio & VoIP** | Client-side **`A8` reverb probe rays** + exact `L0`/AND-mip acoustic occlusion + `P6` listener-centered geodesic diffraction; server forwards encrypted Opus packets unopened (preserving pure-Hirsel server replay) with **`P8` Opus DRED + LACE @ 12 kb/s** and 6-talker cap. | Baked acoustics, OR-mip audio occlusion, server-side voice mixing, NoLACE. |
| **Control Plane** | **Flat Hirsel Fleet:** singleton **`Directory`** Place (server browser + HMAC-SHA256 signed join tickets) + packed **`Squad`** Places (`store@1` durable squad state + `runner@1` live queries + `Room` ephemeral voice/lobby presence) + dedicated **`Match`** Places/hosts running the pure-Hirsel 254-player sim & UDP loop. | External matchmaker microservices, REST polling, heavyweight lobby clusters. |

### 1.1 Visual Direction — Industrial Works (Locked)
- **Art Bible:** `ART-BIBLE-INDUSTRIAL-WORKS.png` — sunlit brutalist industrial architecture with crisp architectural color-blocking, clean readability at 254-player scale, and zero visual clutter.
- **Material & Color Palette:**
  - `WarmConcrete` (`#E6DDD0`): sunlit brutalist halls, piers, parapets, and canal embankments.
  - `SignalRed` (`#C83E2B`): heavy riveted steel truss spans (`RIVET FIELD` bridge), structural cranes, and primary callout accents.
  - `CobaltBlue` (`#2C5AA0`): elevated industrial walkways/catwalks, steel stair rails, and directional signage.
  - `EnamelGreen` (`#2F6F5E`), `SafetyOchre` (`#E3A82B`), and `Terracotta` (`#C95B3C`): factory doors, hazard markings, and brick/terracotta interior partitions.
- **Projected SDF Stencil Decals:** Crisp resolution-independent SDF stencils (`A3`, `B-2`, `R-17`, `S-6`, directional chevrons, hazard bands) anchored on walls, walkways, and bridge piers via `conquest_map.StencilDecalAnchor` for zero-adapter consumption by `14004` Vulkan/Metal.
- **Characters & HUD:** Faceted low-poly faction-blocked soldiers with high-contrast numbered backplates and 4 distinct class silhouettes (Assault, Medic, Engineer, Recon); mid-century `POSTER`-inspired `ui_im` HUD (bold geometric typography, flat color-blocked capture bars, minimal killfeed/ammo readout).
- **Map #1 — `SWISS WORKS` (`A3`) + `RIVET FIELD`:** Brutalist sunlit concrete industrial complex (`SWISS WORKS` `A3`) linked by elevated Cobalt Blue walkways and multi-story breachable halls, divided by a central canal spanned by the destructible Signal Red `RIVET FIELD` steel truss bridge and a secondary footbridge crossing (`conquest_map/`).

---

## 2. Package Boundaries & Dependency Graph

All simulation, voxel, physics, netcode, and control-plane logic stays **pure Hirsel** (`0` foreign symbols) so servers and headless harnesses retain **full deterministic recording and replay** (`SEM-8`). Only the desktop client shell links native archives once Compiler `6379` lands `L1/L2/L2b/FFI-5`.

```
ramshoot/
├── hirsel.hcfg              # Workspace manifest
├── DESIGN.md                # This canonical architecture spec
├── BENCH-254.md             # Real measured 254-bot tick/packet/alloc benchmarks
├── sim/                     # Wave 1: Pure-Hirsel deterministic core (voxel + physics + 254p sim + A7 bitpack + P3 scheduler)
├── bench_254/               # Wave 1: Headless 254-bot 60/120 Hz benchmark (1 unit vs sharded encoder units)
├── determinism/             # Wave 1: Cross-target x86-64 / ARM64 SHA-256 state hash gate
├── fleet_control/           # Wave 1: Flat Fleet Directory Place + packed Squad Place (store@1 + runner@1 + Room)
├── netcode/                 # Wave 2: Full UDP transport, SipHash cookie handshake, clock PID, lag-comp pose ring, P1 FoW, std.sim.udp laws
├── voxel_mesh/              # Wave 2: Zero-alloc SIMD binary greedy mesher (<0.2 ms), Quad8/Quad4, 4 KiB page pool, late-join RLE+flate
├── client_gfx/              # Wave 3 (post-6379): 27-symbol hgfx_* FFI-5 bridge (Metal 3 + Vulkan 1.3 + Cocoa + Wayland + Slang shaders)
└── client_audio/            # Wave 3 (post-6379): CoreAudio/PipeWire SPSC ring + Opus DRED/LACE + A8/P6 voxel acoustics
```

**Core Dependency Rules:**
- `sim` depends **only** on `std@1` — zero I/O, zero `Net`, zero `Clock`, zero FFI.
- `determinism` depends on `sim` + `std@1`.
- `bench_254` depends on `sim` + `std@1` (grants: `Clock`, `Tasks`, `Stdout`).
- `fleet_control` depends on `std@1`, `store@1`, `runner@1` (pure Hirsel Fleet Places).

---

## 3. Core Subsystem Specifications

### 3.1 Voxel World & Dual Occupancy Pyramids (`sim`, `voxel_mesh`)
- **Chunk Geometry:** `32³` interior voxels (`0.25–0.5 m` edge; `>> 5`, `& 31` zero-division addressing).
- **Dual Mip Pyramids (`A1`):**
  - `occ_l0`: `1,024 × u32` (`4 KiB`) exact solid occupancy bitplane (`col = (y << 5) | x`, bit `z`).
  - `occ_l1` (**OR-mip**): `Inline[u64, 8]` (`64 B`, 1 cache line) — bit `(by << 3) | bx` of `occ_l1[bz]` is `1` iff **any** voxel in `4×4×4` brick `(bx, by, bz)` is solid. Used by ballistic DDA to **skip empty space**.
  - `occ_l2` (**OR-octant**): `u8` — 8 bits for `16³` octants (any solid).
  - `and_l1` (**AND-mip, `A1`**): `Inline[u64, 8]` (`64 B`) — bit is `1` iff **all 64** voxels in the `4×4×4` brick are solid. Visibility (Fog-of-War) and audio occlusion rays may terminate early **only** on a set AND-bit, never on an OR-bit (eliminates pop-in and false muffling).
  - `and_l2` (**AND-octant, `A1`**): `u8` — 8 bits for `16³` fully solid octants.
- **15-Bit Face-Pair Air Connectivity (`A3`):**
  - Replaces 6-bit `solid_sides`. Word-parallel air flood inside each `32³` chunk computes `air_conn: u16` (15 bits, one per unordered pair of the 6 faces `{+Y, -Y, +X, -X, +Z, -Z}`).
  - Drives both zero-readback CPU frustum/portal occlusion and `P1` Fog-of-War prefiltering (no air path ⇒ no sightline).
- **Component-Exact Depth-Bounded Even–Shiloach Support Forest (`A2`):**
  - Structural nodes are `(brick, component)` pairs derived from 64-bit intra-brick bit-flooding (handles split bricks holding two disconnected walls).
  - Adjacency stores exact **16-bit face patterns** (`6 × u16 = 12 B` per structural brick); two neighbor bricks connect iff `face_a & face_b != 0`.
  - Material-bounded max span (`wood = 6`, `brick = 10`, `concrete = 14`, `steel = 24` bricks) bounds lifetime work to `O(m · D)` (~144 touches/brick max).
  - Two-phase budgeted invalidation + re-anchoring wavefront runs under Hirsel `bound steps` / `bound bytes 0` (`≤ 1.5 ms` p99/tick under 10 simultaneous collapses) and emits fixed **12-byte** `VoxelCarveCmd` / `DebrisSpawnCmd` wire commands.

### 3.2 Physics & Ballistics (`sim`)
All rigid-body, character and ballistic physics comes from upstream `hirsel.ai/physics@1`; `sim/physics.hirsel` is only the Ramshoot integration layer.
- **Infantry:** `physics.character` kinematic swept-capsule characters stepped by `physics.step_world_with_voxels` against the arena `voxel.World` at the physics-fixed 0.25 m voxel edge (fixed step `1/60` s or `1/120` s; sub-tick fire timestamp `subtick_fire: u8` stamps shots only, never variable-dt movement).
- **Ballistics:** `physics.ballistics.ProjectilePool` with `integrate_ballistic_step` + `trace_ballistic_segment` (voxel DDA, material penetration and ricochet), enemy hitbox tests against the tick's `PoseRing` frame, and lag compensation through `rewind_ballistic_query` over 64-tick `PoseRing`s (capped at `180 ms` rewind).
- **Rigid bodies (vehicles, crates, detached structural islands):** Box3D Soft Step solver in `physics.World` (`physics.create_body`). Cosmetic small debris is client-only and unsynchronized.

### 3.3 Netcode, `P3` Duel Set, `A7` Bitpack & `P1` Fog-of-War (`sim`, `netcode`)
- **Transport Envelope (`≤ 1,200 B` Hard MTU):**
  - `7 B` cleartext AAD (`flags: u8`, `conn_id: u16`, `pkt_seq: u32`) + `16 B` AEAD tag (`packet.Sealer`/`Opener`) + `3–7 B` Yojimbo-compressed 32-bit ACK header + `2 B` `ack_hold_32us` ⇒ **`1,168 B` worst-case usable payload**.
  - Per-client token bucket: **`576 kbit/s` (`72,000 B/s`)** steady downlink, `2,400 B` burst allowance (`146.3 Mbit/s` total server egress for 254 players).
  - Stateless SipHash-2-4 4-second challenge cookies (`≥ 512 B` padded request) + overflow-safe 256-slot replay ring.
- **Channel Partitioning per Datagram:**
  - Ch 0 (Control / Clock / Queue-Depth Feedback / Combat Events): `≤ 192 B/pkt`.
  - Ch 1 (Reliable 12-byte Destruction Stream & Late-Join Fragments): `≤ 256 B/pkt` during active play.
  - Ch 2 (Own `PlayerState` + `P3` Duel Set + Priority-Accumulated Delta Snapshot): fills remaining budget up to `1,200 B`.
- **`P3` Duel-Set Scheduling + Per-Entity Interpolation Delay:**
  - Each viewer maintains a **16-enemy Duel Set** ranked by `(mutual visibility, crosshair aim cone, distance, recent combat)`. Duel-set enemies are packed **every tick** (`16 × ~18 B = ~288 B/pkt`, `≤ 34.6 KB/s` at 120 Hz), slashing duel peeker's advantage from ~93–187 ms down to ~1–2 ticks.
  - Remaining in-scope entities ride the `254 × 254` fixed-point Q8 priority accumulator (`accum_prio += ΔP`) with quadratic age escalation (`64 · (age - 15)²`) proving **`max_age ≤ 30` ticks (zero starvation)**.
  - Client derives each remote entity's interpolation buffer directly from its send class (slewing smoothly on class transition); server lag-comp rewinds each target by the exact schedule-derived delay (capped at `180 ms`) with zero extra per-entity wire fields.
- **`A7` Model-Tagged `bitpack`:**
  - Every field write is `pack_symbol(mut buf, value, model_id)`. Wave 1 maps each `model_id` to exact fixed bit widths; Wave 2 prototype `P2` can drop in static order-0 per-field integer rANS (`~4 B` flush overhead) without touching call sites if it beats fixed packing by `≥ 15%` at `< 2%` tick cost.
- **`P1` Bit-Lane Ray-Bundle Fog-of-War:**
  - Runs at 30 Hz on a dedicated unit over `Shared`/immutable snapshots (enemy-only symmetric pairs: `127 × 127 = 16,129` segments ⇒ `~4,000` tests/tick at 120 Hz), prefiltered by `A3` air connectivity, walking `u64` 8×8 coherent ray bundles with OR-skip and AND-occlude (`A1`), plus velocity look-ahead expansion and 200 ms visibility hysteresis.
- **Client Clock Sync & Prediction:**
  - Server echoes `input_queue_q4: i8` and `input_starved_bits: u8` every snapshot; client runs a discrete PI+D slew controller clamped to `±0.8%` normal (`±2.0%` emergency) with `input_delay_ticks = 0`.
  - Redundant reverse-delta `InputCmd` bundle (`cmd_count = 4..16` ACK-driven, `~25 B` typical) survives 15-packet bursts with zero dropped inputs.
  - Vehicle reconciliation: Driver predicts hull + steering; Passenger/Gunner interpolates hull and predicts turret angles locally, rewinding both hull and targets on fire.

### 3.4 Direct Metal 3 & Direct Vulkan 1.3 GPU Bridge (`client_gfx`, Post-`6379`)
- **27-Symbol Zero-Callback C99 ABI (`hgfx_*`):**
  - Single Hirsel-encoded command stream (`hgfx_frame_encode`) + late-latched camera upload (`hgfx_frame_latch_and_submit`) pays the FFI-6 lock **twice per frame**, never per draw.
  - Typed FFI-5 slice uploads (`hgfx_upload_u8`, `hgfx_upload_u32`, `hgfx_upload_f32`) write directly into Apple Silicon `MTLResourceStorageModeShared | WriteCombined` (0 blit copies) or Vulkan persistently mapped ReBAR/staging rings.
- **Rendering Pipeline (`A5` + `A6`):**
  - Forward shading, **4× MSAA**, **memoryless** depth & MSAA color attachments on Metal, reverse-Z `D32_SFLOAT` (`GREATER_EQUAL`), zero `discard` on opaque voxels (alpha-to-coverage for cutouts), **no TAA**, **no Mesh/Task shaders**.
  - Binary greedy mesher (`<0.2 ms/chunk`, `bound bytes 0`, `Simd[u64, 4]`) outputs 8-byte `Quad8` (and 4-byte `Quad4` for LOD/shadow) into a 4 KiB GPU page pool (`65,536` pages = 256 MiB, O(1) free-stack + 3-frame retire ring).
  - AO diagonal flip executes in the vertex shader over a single static 6 KiB `uint16_t` index buffer; camera-chunk integer subtraction eliminates crack epsilons.
  - Presentation (`A6`): Plain `nextDrawable` (Metal) / `IMMEDIATE` or `MAILBOX` + `VK_EXT_present_timing` (Vulkan) with in-engine empty-queue pacer and 64-byte late-latched view UBO. **No `CAMetalDisplayLink`** (measured 37 ms vs 6.9–13.6 ms).
- **Shaders (`slangc` Build-Time Only):**
  - Single Slang source compiles offline to SPIR-V 1.6 (`-fvk-use-scalar-layout`) and Metal 3.1 `.metallib`, enforcing 4 CI guardrails: `WTexture2D` (never `RWTexture2D`), `SV_VulkanInstanceID`, portable wave subset (no `WaveMulti*`/`WaveMask*`/`WaveShuffle`), and 32-bit atomics only.
  - Zero runtime shader compiles: `MTLBinaryArchive` (`FailOnBinaryArchiveMiss` in CI) + `VK_EXT_graphics_pipeline_library` / persisted `VkPipelineCache`.
- **Windowing & Input (Zero SDL3):**
  - `hgfx_win_macos.m` (~900 LOC): AppKit/Cocoa, `GCMouse` high-priority serial GCD queue for raw unaccelerated deltas, `NSEvent` scroll wheel, `NSWindowOcclusionStateVisible` guard.
  - `hgfx_win_wayland.c` (~1,000 LOC): `libwayland-client` + `zwp_relative_pointer_v1` + `zwp_pointer_constraints_v1` (`NULL` region) + `wp_fractional_scale_v1` + `libxkbcommon` + raw evdev scancodes (and NEVER binds `wp_tearing_control_v1` directly on a Vulkan surface).
  - Exact Compiler `6379` L1 symbol allowlists (181 macOS symbols incl. 18 `libSystem` additions; 70 Linux gfx/win/input + 30 PipeWire symbols) live in `PROSPECT-DIRECT-METAL-VULKAN.md §7`.

### 3.5 Flat Hirsel Fleet Control Plane (`fleet_control`)
- **`Directory` Singleton Place (`store@1` + `runner@1`):**
  - Durable `matches` table (`match_id -> MatchListing` with region, map, mode, endpoint, players/max_players, tick_hz, heartbeat_ms, status).
  - Live `query` subscription streams server-browser updates directly to clients.
  - `mint_ticket` issues compact HMAC-SHA256 signed `JoinTicket` payloads bound to `(match_id, squad_id, player_id, issued_ms, expires_ms)` verified in constant time via `std.hmac.equal` by the `Match` server before admitting UDP handshakes.
- **Packed `Squad` Place (`store@1` + `runner@1` + `Room`):**
  - Durable `squads` table tracks up to 8 members per squad, leader, ready bitmask, selected region, and active `match_id` + `JoinTicket` assignment.
  - Live `query` syncs squad roster/ready state; `runner.room` provides ephemeral low-latency squad lobby/voice signaling (`SquadSignal`: `ReadyPing | VoiceOffer | ChatText | MatchReady`) with automatic roster revision tracking.
- **Dedicated `Match` Place/Host:**
  - Pure-Hirsel 254-player simulation + batched UDP server (`host.udp_bind_group`), registering heartbeats with `Directory` and verifying `JoinTicket` signatures offline without round-tripping to `Directory` during play.

---

## 4. Exact Performance, Memory & Wire Budgets

| Budget | Target | Enforcement / Verification |
|---|---|---|
| **Server Tick Wall-Clock (254 bots)** | `≤ 8.33 ms` @ 120 Hz (`≤ 16.67 ms` @ 60 Hz); target `< 4.0 ms` p99 sim+encode | `bench_254` release run on host (`BENCH-254.md`) |
| **Hot-Tick Heap Allocations** | **`0 B`** per tick (sim + DDA + carve + Soft Step + packet pack) | Enforced by Hirsel `bound bytes 0 { ... }` |
| **Max UDP Datagram** | **`≤ 1,200 B`** (`1,168 B` worst-case payload) | Asserted per packet in `sim` + `bench_254` laws |
| **Client Downlink Cap** | **`576 kbit/s` (`72,000 B/s`)** steady (`2,400 B` burst) | Token bucket + `P3` duel set + priority accumulator |
| **Total Server Egress (254p)** | **`≤ 146.3 Mbit/s` (`18.3 MB/s`)** | `254 × 576 kbit/s` |
| **Netcode Server RAM (254p)** | **`~6.5 MB`** flat preallocated (`Columns[T]` + `Inline`) | Preallocated at match init; zero runtime growth |
| **Chunk Remesh Latency** | **`< 0.20 ms` p99** (`< 0.12 ms` median) per `32³` chunk | Wave 2 `voxel_mesh` `Simd[u64, 4]` mesher under `bound bytes 0` |
| **10-Building Collapse Step** | **`≤ 1.5 ms` p99/tick** | Budgeted `A2` Even–Shiloach forest under `bound steps` |
| **Client Frame Time** | **`≤ 4.17 ms`** (240 Hz) / **`≤ 8.33 ms`** (120 Hz) | Wave 3 `client_gfx` forward 4× MSAA + Hi-Z + `A6` pacer |
| **Cross-ISA Determinism** | **Bit-identical SHA-256** across x86-64 Linux & ARM64 macOS | `determinism` gate (Fable Prototype Step 2) |

---

## 5. Wave 1 → Wave 3 Delivery Roadmap

### Wave 1 — Zero-Blocker Pure-Hirsel Core (This Milestone)
- Canonical `DESIGN.md` synthesizing all 4 summit reports and locked rulings.
- `sim`: Pure-Hirsel `Columns[T]` 254-player SoA state, `32³` chunks with `L0`/`L1`/`L2` OR-mip + `A1` AND-mip + `A3` 15-bit air connectivity + `A2` 16-bit `(brick, component)` support checks, 12-byte deterministic `VoxelCarveCmd`, swept-capsule infantry, 2,500-projectile hierarchical DDA ballistics, `A4` Soft Step deterministic rigid-body solver, `A7` `(symbol, model)` `bitpack`, `P3` 16-enemy duel-set + priority accumulator `≤ 1,200 B` packer, all running under `bound bytes 0`.
- `bench_254`: Headless 254-bot server benchmark (60 Hz & 120 Hz), comparing 1-unit vs sharded encoder units (`Latest[T]` + `Shared[T]` + `task.spawn_unit`), recording real measured wall-clock p50/p95/p99 ms, 0 allocations, and packet byte fills in `BENCH-254.md`.
- `determinism`: Seeded 254-bot + carve + projectile + Soft-Step canonical SHA-256 hash gate ready for x86-64 Linux vs ARM64 macOS CI.
- `fleet_control`: `Directory` singleton Place (server browser + HMAC-SHA256 signed join tickets) and packed `Squad` Place (`store@1` + `runner@1` + `Room`) with passing live socket laws.

### Wave 2 — Full Pure-Hirsel Netcode, Voxel Mesher & Frontier Prototypes (`P1`–`P3`, `P6`)
- `netcode`: Complete UDP framing over `host.udp_bind_group` + `packet.Sealer`/`Opener`, SipHash stateless handshake, 256-slot replay ring, server-queue-depth clock PID, per-(viewer, entity) acked baselines + burst-loss recovery, 64-tick `1.04 MB` lag-comp pose ring, and all 7 `std.sim.udp` Gilbert–Elliott verification laws.
- `voxel_mesh`: `Simd[u64, 4]` binary greedy mesher (`<0.2 ms`), `Quad8`/`Quad4` packing, O(1) 4 KiB page-pool allocator, full multi-chunk `A2` Even–Shiloach collapse job scheduler, and RLE+`std.flate` late-join streaming.
- Prototype decisions: `P1` bit-lane ray-bundle Fog-of-War benchmark, `P2` static order-0 per-field rANS vs fixed `bitpack`, `P3` duel-set lag-comp error under 15% Gilbert–Elliott loss, `P6` 64³ geodesic diffraction flood.

### Wave 3 — Native Client Shell (Unblocked by Compiler `6379` `L1/L2/L2b/FFI-5`)
- `client_gfx`: `hgfx_vulkan.c` + `hgfx_win_wayland.c` (Linux Vulkan 1.3 + Wayland) and `hgfx_metal.m` + `hgfx_win_macos.m` (macOS Metal 3 + Cocoa), Slang build-time shader pipeline (`.spv` + `.metallib`), and `P4`/`P5`/`P7`/`P9` GPU benchmarks.
- `client_audio`: CoreAudio + PipeWire SPSC audio ring, pinned `libopus` 1.5 with `P8` DRED + LACE @ 12 kb/s, and `A8` reverb probe + exact L0/AND-mip occlusion.
- Playable 254-player cross-platform macOS + Linux client connected to live Hirsel Fleet `Directory`/`Squad`/`Match` Places.

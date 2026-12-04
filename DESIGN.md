# Ramshoot — Canonical Architecture Specification

**Status:** Locked `/wholehog` Architecture (Sam, 2026-12-01/02)  
**Target:** 254-player, 60–120 Hz destructible-voxel desktop FPS (macOS Apple Silicon + Linux x86-64/ARM64)  
**Language & Runtime:** The server, simulation, and Fleet control plane run in Hirsel. The desktop client uses native audio through `miniaudio` and `opus_native`, and will use `gfx` for GPU and windowing.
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
| **World Geometry** | **Hybrid:** `0.5 m` destructible voxel structures (`32³` chunks, `L0`/`L1`/`L2` OR-mip + `A1` AND-mip, `A3` 15-bit face-pair air connectivity, `A2` 16-bit `(brick, component)` depth-bounded Even–Shiloach support forest) + **crisp low-poly instanced meshes** for soldiers, weapons, and vehicles. | `62³` non-pow2 chunks, 6-bit `solid_sides`, voxel-only characters, HDT/Euler-tour dynamic trees, precomputed PVS. |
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

## 2. Package boundaries and dependency graph

The workspace has 13 members. `server_app` runs the live `server` loop. The isolated `sim`
kernel has no I/O and feeds `bench_254` and the pinned determinism gate. `client_audio` uses
the native archives supplied by `hirsel.ai/miniaudio@1` and `hirsel.ai/opus_native@1`.

```
ramshoot/
├── hirsel.hcfg       # Workspace manifest
├── hirsel.lock       # Resolved dependency graph and package pins
├── BENCH-254.md      # Headless benchmark and live UDP soak measurements
├── sim/             # Isolated benchmark and determinism kernel
├── bench_254/       # 254-bot benchmark at 60 and 120 Hz
├── determinism/     # Pinned state, packet, and combined SHA-256 hashes
├── fleet_control/   # Directory and Squad Places, join tickets
├── game_rules/      # Conquest scoring, match phases, weapons, combat
├── conquest_map/    # SWISS WORKS and RIVET FIELD, carves, collapse
├── vehicles/        # Jeep, Tank, Heli, rubble, lag-compensated hitboxes
├── server/          # Authoritative match, UDP sessions, sharded movement and snapshots
├── server_app/      # Dedicated server CLI and match tick pacing
├── client_core/     # UDP session, prediction, interpolation, HUD model
├── client_audio/    # Playback, Opus VoIP, voxel acoustics
├── client_hud/      # ui_im match HUD, minimap, scoreboard
├── client_render/   # HGFX commands, chunk page pool, scene instances
└── client_app/      # Native client, input, and headless GPU laws
```

`client_app` is the 14th member and integrates the pinned `gfx`, `miniaudio`, and
`opus_native` packages with the Linux client.

| Member | Direct dependencies |
|---|---|
| `sim` | `std@1`, `math3d@1`, `voxel@1`, `physics@1`, `netcode@1` |
| `bench_254` | `std@1`, `netcode@1`, `sim` |
| `determinism` | `std@1`, `voxel@1`, `sim` |
| `fleet_control` | `std@1`, `store@1`, `runner@1` |
| `game_rules` | `std@1` |
| `conquest_map` | `std@1`, `math3d@1`, `voxel@1`, `game_rules` |
| `vehicles` | `std@1`, `physics@1`, `math3d@1`, `voxel@1`, `game_rules`, `conquest_map` |
| `server` | `std@1`, `netcode@1`, `netcode_io@1`, `bitpack@1`, `math3d@1`, `voxel@1`, `physics@1`, `fleet_control`, `game_rules`, `conquest_map`, `vehicles` |
| `server_app` | `std@1`, `server`, `fleet_control` |
| `client_core` | `std@1`, `netcode@1`, `netcode_io@1`, `math3d@1`, `voxel@1`, `physics@1`, `fleet_control`, `game_rules`, `conquest_map`, `server` |
| `client_audio` | `std@1`, `miniaudio@1`, `opus_native@1`, `voxel@1`, `math3d@1`, `game_rules`, `conquest_map`, `client_core` |
| `client_hud` | `std@1`, `ui_im@1`, `netcode@1`, `math3d@1`, `client_core`, `game_rules`, `conquest_map`, `server` |
| `client_render` | `std@1`, `voxel@1`, `math3d@1`, `ui_im@1`, `conquest_map`, `game_rules`, `vehicles`, `client_core`, `client_hud` |
| `client_app` | `std@1`, `gfx@1`, `miniaudio@1`, `opus_native@1`, `ui_im@1`, `math3d@1`, `voxel@1`, `netcode@1`, `client_core`, `client_render`, `client_hud`, `client_audio`, `conquest_map`, `game_rules`, `server`, `fleet_control` |

---

## 3. Core Subsystem Specifications

### 3.1 Voxel world and dual occupancy pyramids

`hirsel.ai/voxel@1` provides voxel storage, carves, collapse, and the SIMD greedy mesher.
`conquest_map` builds and updates the live map. `sim/voxel.hirsel` builds the benchmark arena.

- **Chunk geometry.** Each `32³` chunk uses a `0.5 m` voxel edge. Coordinates use `>> 5` and `& 31` for chunk and local indices.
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

### 3.2 Physics and ballistics

`hirsel.ai/physics@1` provides character, rigid-body, and ballistic physics. `server` integrates
them with `game_rules`, `conquest_map`, and `vehicles`. The benchmark arena uses its own
integration in `sim/physics.hirsel`.

- **Infantry.** Swept-capsule characters move against the `voxel.World` at a 0.5 m voxel edge and a fixed step of 1/60 s or 1/120 s. `subtick_fire` timestamps shots. The live server can partition character movement across persistent shards.
- **Ballistics:** `physics.ballistics.ProjectilePool` with `integrate_ballistic_step` + `trace_ballistic_segment` (voxel DDA, material penetration and ricochet), enemy hitbox tests against the tick's `PoseRing` frame, and lag compensation through `rewind_ballistic_query` over 64-tick `PoseRing`s (capped at `180 ms` rewind).
- **Rigid bodies (vehicles, crates, detached structural islands):** Box3D Soft Step solver in `physics.World` (`physics.create_body`). Cosmetic small debris is client-only and unsynchronized.

### 3.3 Netcode, duel set, packing, and fog of war

`server` and `client_core` implement the live UDP match using `hirsel.ai/netcode@1` and its
`netcode_io@1` subpackage. Clients use dedicated UDP sockets. Server movement and snapshot
encoding can run across persistent shards, with each shard sending through a socket in the
same bound UDP endpoint.

- **Transport Envelope (`≤ 1,200 B` Hard MTU):**
  - `SERVER_MAX_DATAGRAM_BYTES` sets the 1,200 B cap. Subtracting the 7 B cleartext header, 16 B AEAD tag, up to 7 B ACK header, and 2 B `ack_hold_32us` gives a derived worst-case payload of 1,168 B.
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
  - `server/match_server.hirsel` uses `bitpack.reader` for inputs, and `netcode.wire` packs snapshots. The `P2` prototype would compare static order-0 per-field integer rANS with fixed packing. Its targets are at least 15% smaller packets and less than 2% additional tick cost.
- **`P1` fog of war.** The server's tick loop calls `netcode.fow.step_fow_slice` for the staggered 30 Hz visibility update. The server refreshes the flattened voxel world after carves and keeps vehicles visible. Visibility tests use voxel occupancy with OR-mip skipping and AND-mip occlusion.
- **Client Clock Sync & Prediction:**
  - Server echoes `input_queue_q4: i8` and `input_starved_bits: u8` every snapshot; client runs a discrete PI+D slew controller clamped to `±0.8%` normal (`±2.0%` emergency) with `input_delay_ticks = 0`.
  - Redundant reverse-delta `InputCmd` bundle (`cmd_count = 4..16` ACK-driven, `~25 B` typical) survives 15-packet bursts with zero dropped inputs.
  - Vehicle reconciliation: Driver predicts hull + steering; Passenger/Gunner interpolates hull and predicts turret angles locally, rewinding both hull and targets on fire.

### 3.4 Rendering and the native GPU bridge

`client_render` emits and validates an 18-opcode HGFX command stream. It builds the
camera and culling data, streams voxel pages, and packs soldier, vehicle, rubble, viewmodel,
and SDF decal records. Scene rendering and the `client_hud` draw list share a selectable
output texture, which defaults to the swapchain. `latch_late_view` updates the camera
uniforms before submission.

The following GPU, shader, and windowing requirements apply to the `client_app` integration
with `hirsel.ai/gfx`.

- **27-symbol zero-callback C99 bridge target.**
  - `hgfx_frame_encode` takes the Hirsel command stream. `hgfx_frame_latch_and_submit` takes the late-latched camera data. The target is two FFI-6 locks per frame.
  - Typed FFI-5 slice uploads (`hgfx_upload_u8`, `hgfx_upload_u32`, `hgfx_upload_f32`) write directly into Apple Silicon `MTLResourceStorageModeShared | WriteCombined` (0 blit copies) or Vulkan persistently mapped ReBAR/staging rings.
- **Rendering Pipeline (`A5` + `A6`):**
  - Forward shading, **4× MSAA**, **memoryless** depth & MSAA color attachments on Metal, reverse-Z `D32_SFLOAT` (`GREATER_EQUAL`), zero `discard` on opaque voxels (alpha-to-coverage for cutouts), **no TAA**, **no Mesh/Task shaders**.
  - The `hirsel.ai/voxel@1` binary greedy mesher uses `Simd[u64, 4]` and outputs 8-byte `Quad8` records, with 4-byte `Quad4` records for LOD and shadows. `client_render/chunk_pool.hirsel` manages 4 KiB GPU pages with an O(1) free stack and a three-frame retire ring. The default is 2,048 pages (8 MiB), with a ceiling of 65,536 pages (256 MiB).
  - AO diagonal flip executes in the vertex shader over a single static 6 KiB `uint16_t` index buffer; camera-chunk integer subtraction eliminates crack epsilons.
  - Presentation uses plain `nextDrawable` on Metal and `IMMEDIATE` or `MAILBOX` with `VK_EXT_present_timing` on Vulkan. `A6` pairs an empty-queue pacer with a 64-byte late-latched view UBO.
- **Shaders (`slangc` Build-Time Only):**
  - Single Slang source compiles offline to SPIR-V 1.6 (`-fvk-use-scalar-layout`) and Metal 3.1 `.metallib`, enforcing 4 CI guardrails: `WTexture2D` (never `RWTexture2D`), `SV_VulkanInstanceID`, portable wave subset (no `WaveMulti*`/`WaveMask*`/`WaveShuffle`), and 32-bit atomics only.
  - Zero runtime shader compiles: `MTLBinaryArchive` (`FailOnBinaryArchiveMiss` in CI) + `VK_EXT_graphics_pipeline_library` / persisted `VkPipelineCache`.
- **Windowing & Input (Zero SDL3):**
  - `hgfx_win_macos.m` (~900 LOC): AppKit/Cocoa, `GCMouse` high-priority serial GCD queue for raw unaccelerated deltas, `NSEvent` scroll wheel, `NSWindowOcclusionStateVisible` guard.
  - `hgfx_win_wayland.c` (~1,000 LOC): `libwayland-client` + `zwp_relative_pointer_v1` + `zwp_pointer_constraints_v1` (`NULL` region) + `wp_fractional_scale_v1` + `libxkbcommon` + raw evdev scancodes (and NEVER binds `wp_tearing_control_v1` directly on a Vulkan surface).
  - Exact Compiler `6379` L1 symbol allowlists (181 macOS symbols incl. 18 `libSystem` additions; 70 Linux gfx/win/input + 30 PipeWire symbols) live in `PROSPECT-DIRECT-METAL-VULKAN.md §7`.

### 3.5 Fleet control plane and dedicated server
- **`Directory` Singleton Place (`store@1` + `runner@1`):**
  - Durable `matches` table (`match_id -> MatchListing` with region, map, mode, endpoint, players/max_players, tick_hz, heartbeat_ms, status).
  - Live `query` subscription streams server-browser updates directly to clients.
  - The lobby limits ticket requests per client address. Each revision 4 ticket binds the match, epoch, reservation, squad, player, lifetime, carrier and recipient to the server's per-boot HMAC key. The HTTPS mint wraps separate client-send and server-send secrets for that recipient. The match authenticates the ticket and the client's connect proof before spending the reservation. An identical retry from the original peer can recover its accepted reply.
- **Packed `Squad` Place (`store@1` + `runner@1` + `Room`):**
  - Durable `squads` table tracks up to 8 members per squad, leader, ready bitmask, selected region, and active `match_id` + `JoinTicket` assignment.
  - Live `query` syncs squad roster/ready state; `runner.room` provides ephemeral low-latency squad lobby/voice signaling (`SquadSignal`: `ReadyPing | VoiceOffer | ChatText | MatchReady`) with automatic roster revision tracking.
- **Dedicated `Match` Place/Host:**
  - `server` runs the 254-player simulation and batched UDP loop. It verifies join tickets locally and can build a `MatchListing` for the Directory. The standalone `server_app` CLI uses that listing to report its bound endpoint and map.
  - `server_app` configures bind address, tick rate, bot count, and shard count. Its defaults are 120 Hz, 64 bots, and eight shards. Bots seek conquest objectives and can crew Jeeps, Tanks, and Helicopters.

### 3.6 Client session, HUD, and audio

`client_core` owns the UDP session, predicts local movement and weapons, interpolates the
remote scene, and maintains the HUD model. `client_hud` uses `ui_im@1` to build the minimap,
scoreboard, and in-match overlays.

`client_audio` uses the `miniaudio@1` SPSC playback ring on PipeWire and CoreAudio.
It mixes 48 kHz stereo SFX with HRTF, exact `L0`/AND-mip occlusion, and `A8` listener reverb.
`opus_native@1` encodes 20 ms mono VoIP frames at a configured 32 kb/s and provides DRED and
LACE. The client mixes squad voice as dry radio and spatializes proximity voice. The `P8`
12 kb/s target remains part of the audio design.

---

## 4. Performance, memory, and wire budgets

The 120 Hz tick budget is 8.33 ms. The live soak covers authenticated input ingestion through
the final UDP send. Both rows use release measurements from [BENCH-254.md](BENCH-254.md).

| Workload | Ticks | p50 | p99 | Max |
|---|---:|---:|---:|---:|
| `bench_254`, 254 bots, 8 shards | 600 | 3.99 ms | 4.52 ms | 6.15 ms |
| Live loopback soak, 254 authenticated UDP sockets, 8 shards | 120 | 5.62 ms | 6.24 ms | 6.53 ms |

Both runs recorded zero `bound bytes 0` refusals. The live soak delivered all 30,480 inputs
and 30,480 snapshots, with a maximum datagram of 1,200 B.

| Budget | Target | Enforcement / Verification |
|---|---|---|
| **Server tick wall time** | `≤ 8.33 ms` at 120 Hz and `≤ 16.67 ms` at 60 Hz | `bench_254` and the live UDP soak |
| **Hot-Tick Heap Allocations** | **`0 B`** per tick (sim + DDA + carve + Soft Step + packet pack) | Enforced by Hirsel `bound bytes 0 { ... }` |
| **Max UDP datagram** | `≤ 1,200 B` (derived worst-case payload of 1,168 B) | `server` and `client_core` laws check `SERVER_MAX_DATAGRAM_BYTES` |
| **Client Downlink Cap** | **`576 kbit/s` (`72,000 B/s`)** steady (`2,400 B` burst) | Token bucket + `P3` duel set + priority accumulator |
| **Total Server Egress (254p)** | **`≤ 146.3 Mbit/s` (`18.3 MB/s`)** | `254 × 576 kbit/s` |
| **Netcode Server RAM (254p)** | **`~6.5 MB`** flat preallocated (`Columns[T]` + `Inline`) | Preallocated at match init; zero runtime growth |
| **Chunk remesh latency** | `< 0.20 ms` p99 and `< 0.12 ms` median per `32³` chunk | `hirsel.ai/voxel@1` `Simd[u64, 4]` mesher under `bound bytes 0` |
| **10-Building Collapse Step** | **`≤ 1.5 ms` p99/tick** | Budgeted `A2` Even–Shiloach forest under `bound steps` |
| **Client frame time** | `≤ 8.33 ms` (120 Hz) | Pending `client_app` measurement with forward 4× MSAA, Hi-Z, and the `A6` pacer |
| **Cross-ISA determinism** | Bit-identical SHA-256 across x86-64 Linux and ARM64 macOS | `determinism` checks the pinned state, packet, and combined hashes |

---

## 5. Delivery roadmap

### Wave 1 — Core and verification

`sim`, `bench_254`, and `determinism` provide the isolated 254-bot scenario, the 60/120 Hz
topology comparison, and the pinned hash gate. `fleet_control` provides the Directory and
Squad Places and signed join tickets.

### Wave 2 — Live match and client libraries

The live match runs `game_rules`, `conquest_map`, and `vehicles` through `server` and the
dedicated `server_app` CLI. UDP transport comes from `hirsel.ai/netcode@1` and
`netcode_io@1`. The mesher comes from `hirsel.ai/voxel@1`, with page allocation and upload
spans in `client_render`. `client_core`, `client_hud`, and `client_render` cover session
handling, prediction, UI, and command encoding. `client_audio` already links the native
playback and Opus archives.

### Wave 3 — Native desktop client

`client_app` links Vulkan 1.3, Wayland, PipeWire, and the existing UDP session libraries.
`--solo` starts a loopback match with bots. `--connect IP:PORT` joins a standalone server.
The headless laws read back SWISS WORKS with the POSTER HUD and exercise 60 interactive
loopback frames. Frame command encoding and late latching run under `bound bytes 0`.
The pinned `gfx` frame-begin and input wrappers allocate scratch lists.

The Cocoa/Metal route needs a precompiled shader library from the pinned `gfx` shaders.
The pin ships the Vulkan shader binaries. On macOS, compile the pinned shaders with
its `shaders/build_shaders.sh` and pass the resulting library to
`python3 client_app/build_assets.py GFX_CHECKOUT --metal-library PATH` before building.
The Darwin archives declare the Metal, Cocoa, and CoreAudio framework dependencies.
The macOS client and the connection to Fleet Directory and Squad remain delivery work.

Prototype gates cover `P1` fog-of-war cost, `P2` fixed packing versus rANS, `P3` duel-set
rewind under burst loss, `P6` geodesic diffraction, and the `P4`, `P5`, `P7`, and `P9`
GPU measurements.

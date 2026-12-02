# Ramshoot 254-bot match server benchmark

Measured on 2026-12-02 on Linux x86-64, AMD Ryzen 9 5950X, with Hirsel `d3704d2902216f7b729720c39765a98a5bbaa1f1` and LLVM `--release`.
The workspace pins `bitpack@0d14540a`, `math3d@33879685`, `voxel@a513615f`,
`physics@8be3e234`, `netcode@0913b1d6` (including `netcode_io`), `ui_im@b91d2b92`,
`miniaudio@144647bc`, and `opus_native@ced4ebbf`. Full revisions are in `hirsel.lock`.

The timing run used nine shielded physical cores (CPUs `16-23,28`) and a 2 GiB memory cap.
The benchmark process peaked at 60,528 KiB RSS. The toolchain was built on Kiln RE with
`./.buck2/bin/buck2 build --target-platforms //tools/buck2:release //:hirsel-toolchain --show-full-output`.

---

## 1. Workload Description

Every simulated tick executes the full deterministic server workload strictly inside Hirsel `bound bytes 0 { ... }` (zero heap allocations permitted):
- **254 active bots** running deterministic steering/aim AI as `hirsel.ai/physics` kinematic swept-capsule characters (`physics.character`, stepped via `physics.step_world_with_voxels` in 1-unit mode and partitioned in parallel via `physics.step_character_shard` / `merge_character_shard` / `step_world_after_characters` in sharded mode) against 32 pre-materialized `hirsel.ai/voxel` `32³` chunks (`4 × 2 × 4` chunks = `128 × 64 × 128` voxels at native `WorldConfig.voxel_size_m = 0.5` = `64 m × 32 m × 64 m` arena).
- **16 Box3D dynamic crates** (`physics.create_body`, Soft Step solver) colliding with the voxel arena and the characters.
- **Fixed-step ballistics** (`physics.World.projectiles` + `ProjectileHit` records): stepped inside `physics.step_world_with_voxels` / `step_world_after_characters`, with enemy hitbox tests (`ray_vs_capsule` / `ray_vs_obb`) against the tick's `PoseRing` frame through an XZ player broadphase.
- **64-tick `PoseRing` hitbox recording** (single caller-sized 254-player `new_pose_ring(254)`) backing `rewind_ballistic_query` lag compensation via `physics.voxel_collide.with_static_world`.
- **Deterministic 12-byte voxel carves** (`voxel.VoxelCarveCmd`) via `voxel.apply_carve_cmd` on explosive `HitVoxel` events and periodic structural blasts, with `A3` air-visibility refresh.
- **254 client snapshot packets per tick** scheduled and wire-encoded through upstream **`hirsel.ai/netcode`** (`NetServer`, `ViewerSlice`, `PriorityScheduler`, `ServerBaselines`, `netcode.wire` bitpacking) strictly under the `≤ 1,200 B` UDP MTU ceiling.

Three threading topologies are measured identically at **60 Hz (300 ticks)** and **120 Hz (600 ticks)**:
1. **`1-unit`**: Simulation + all 254 client snapshot encodings sequentially in one unit.
2. **`4-shard`**: Lead unit fans out zero-copy `Shared[CharTickFrame]` and `Shared[SnapshotFrame]` (plus `Latest[SnapshotFrame]`) to **4 persistent worker units** (63–64 characters & viewers each), parallelizing both character physics (`step_character_shard`) and `ViewerSlice` snapshot encoding.
3. **`8-shard`**: Same character-physics + `ViewerSlice` encoder fan-out across **8 persistent worker units** (31–32 characters & viewers each).

---

## 2. Measured Tick Latencies (`ms`)

### 60 Hz Match (`16.67 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 5.304 | 5.885 | 6.009 | 6.133 | **24.752** | **25.501** | **25.724** | **26.069** | **0** |
| **4-shard** | 1.845 | 2.233 | 2.415 | 2.454 | **6.933** | **7.380** | **7.595** | **7.756** | **0** |
| **8-shard** | 1.211 | 1.582 | 1.695 | 1.718 | **3.864** | **4.221** | **4.414** | **5.962** | **0** |

- Activity (300 ticks): `13,270` shots, `1,455` hits, `180` carves. Packet checksum across all three topologies: **`ee3978713aa7b214`** (bit-identical).

### 120 Hz Match (`8.33 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 5.140 | 5.550 | 5.956 | 6.238 | **24.391** | **25.157** | **25.962** | **26.364** | **0** |
| **4-shard** | 2.014 | 2.301 | 2.438 | 2.681 | **7.027** | **7.453** | **7.600** | **7.860** | **0** |
| **8-shard** | 1.355 | 1.654 | 1.762 | 1.803 | **3.994** | **4.367** | **4.519** | **6.149** | **0** |

- Activity (600 ticks): `26,480` shots, `2,802` hits, `364` carves. Packet checksum across all three topologies: **`cf1b2d5ce30a00e0`** (bit-identical).

### 120 Hz tick budget passed with 4 and 8 shards

The release benchmark exited successfully. The eight-shard run measured 4.519 ms p99 and 6.149 ms max against the 8.33 ms budget. The four-shard run measured 7.600 ms p99 and 7.860 ms max. Physics reads `voxel.World` directly for both runs. The packet checksums and activity counters match across all three topologies.

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,180 / 1,198 / 1,200 B` | `1,180 / 1,198 / 1,200 B` | `≤ 1,200 B` | **PASS** |
| **Entities Packed / Packet** | **78** | **80** | `≥ 45` target | **PASS** |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** | **16 / 16** | `16` every tick | **PASS** |
| **Worst-Case Entity Age** | **24 ticks** | **25 ticks** | `≤ 30 ticks` | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals** | **`0` refusals** | `0 B` | **PASS** |
| **120 Hz Sharded Total p99** | — | **`4.519 ms` (8-shard)** | `< 8.33 ms` | **PASS** |

---

## 4. Cross-Target Determinism Gate (`determinism`)

- Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 physics characters + 16 Box3D crates on native `0.5 m` 32-chunk arena, 5,562 shots, 485 hits, 81 carves, 1,447 voxels carved, 16-viewer `hirsel.ai/netcode` packet stream, `max_wire_bytes = 1,200 B`, `alloc_failures = 0`):
- `state_sha256    = 5531c58b18fbf2c9e0c902d6ca1e6d3e0f47bc506d157e0c45ae56158eeaac72`
- `packet_sha256   = f22dde5e000d5e72b0776768bcfdc84db3e0609ab3ffb18edbc900dc0239abc1`
- `combined_sha256 = 2d377feb43fd823ada76206b36ef2ac1c2c2c95f7e749db7c78c2bd27c79f814`
- Verified byte-identical between dev (`hirsel test`) and LLVM `--release` builds and pinned in `determinism/determinism_laws.hirsel`. `state_sha256` covers `physics.hash_world_sha256` (bodies + characters) alongside player, projectile and chunk state.

## 5. Dedicated-socket loopback soak

The release law opened 254 authenticated UDP client sockets and exercised 12 ticks at 120 Hz
with eight persistent server shards. All 3,048 inputs arrived and all 3,048 snapshots decoded
on their destination sockets. Peak datagram size was 1,200 B. There were zero drops and
zero `bound bytes 0` refusals.

Measured on the Ryzen 9 5950X with Hirsel `d3704d29`, LLVM `--release`, and shielded CPUs
`16-23,28` with a 2 GiB memory cap. The gate measures server wall time from input ingestion
through the final UDP send. It requires p99 strictly below 8.33 ms.

| Stage | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
|---|---:|---:|---:|---:|
| Authenticated UDP ingress | 0.368 | 0.490 | 0.490 | 0.490 |
| Movement prep, step and merge | 1.532 | 1.964 | 1.964 | 1.964 |
| Gameplay and snapshot preparation | 0.352 | 0.382 | 0.382 | 0.382 |
| Snapshot encoding, AEAD and handoffs | 2.935 | 3.435 | 3.435 | 3.435 |
| UDP sends | 1.301 | 1.334 | 1.334 | 1.334 |
| **Total** | **6.465** | **7.460** | **7.460** | **7.460** |

The slowest movement shard per tick took 1.401 ms at p50 and 1.712 ms at max. The slowest
snapshot shard took 3.286 ms at p50 and 3.496 ms at max. The lead sends finished batches while
other shards still encode. The snapshot row excludes time the lead spends in UDP sends.
Nearest-rank p95 and p99 both select the slowest of the 12 ticks.

Build the benchmark and run both release gates on the shielded cores.

```sh
HIRSEL=/workspace/code/ramshoot-toolchain/d3704d29/hirsel
export TMPDIR=/dev/shm/hirsel-14000g HIRSEL_JOBS=2 HIRSEL_MEMORY_LIMIT=2G
mkdir -p "$TMPDIR"
timing=/workspace/code/hirsellang/core/tools/timing_shield.py
"$HIRSEL" build bench_254 --release --locked -o ./bench_254_bin
python3 "$timing" run --also 4-7,12,20-23,28 -- \
  python3 "$timing" scope 2147483648 -- taskset -c 16-23,28 \
  /usr/bin/time -f 'max_rss_kib=%M' ./bench_254_bin
python3 "$timing" run --also 4-7,12,20-23,28 -- \
  python3 "$timing" scope 2147483648 -- taskset -c 16-23,28 \
  python3 server/check_live_soak.py --hirsel "$HIRSEL"
```

The check runs `hirsel test server --release --rerun --exact
ramshoot.ai/server@0/server/law_3_254_bot_loopback_udp_soak` and enforces the timing threshold
on the executed law's output.

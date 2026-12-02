# Ramshoot — Headless 254-Bot Match Server Benchmark (`BENCH-254.md`)

Measured on 2026-12-02 on Linux x86-64, AMD Ryzen 9 5950X, with Hirsel `fe47a88f` and LLVM `--release`.
`bench_254` and `sim` use `physics@22fce973`, `math3d@c4d97070`, `voxel@99c745eb`, `netcode@706720a7`, and `bitpack@fc9697a1`.

Build with `hirsel build bench_254 --release --locked`. The timing run used nine shielded physical cores (CPUs `16-23,28`) and a 2 GiB memory cap. Peak memory was 71 MiB.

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
| **1-unit** | 4.942 | 5.550 | 5.666 | 5.843 | **22.881** | **24.045** | **24.733** | **25.811** | **0** |
| **4-shard** | 1.749 | 2.217 | 2.352 | 2.556 | **6.599** | **7.584** | **8.319** | **9.873** | **0** |
| **8-shard** | 1.217 | 1.603 | 1.852 | 2.749 | **3.810** | **4.463** | **6.084** | **6.601** | **0** |

- Activity (300 ticks): `13,270` shots, `1,455` hits, `180` carves. Packet checksum across all three topologies: **`ee3978713aa7b214`** (bit-identical).

### 120 Hz Match (`8.33 ms` tick budget)

| Topology | Sim p50 | Sim p95 | Sim p99 | Sim max | **Total p50** | **Total p95** | **Total p99** | **Total max** | `bound bytes 0` Refusals |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1-unit** | 4.908 | 5.412 | 5.521 | 5.683 | **23.284** | **24.382** | **24.882** | **25.438** | **0** |
| **4-shard** | 1.863 | 2.181 | 2.288 | 2.418 | **6.510** | **7.072** | **7.321** | **8.252** | **0** |
| **8-shard** | 1.304 | 1.538 | 1.652 | 1.684 | **3.716** | **4.047** | **4.122** | **5.950** | **0** |

- Activity (600 ticks): `26,480` shots, `2,802` hits, `364` carves. Packet checksum across all three topologies: **`cf1b2d5ce30a00e0`** (bit-identical).

### 120 Hz tick budget passed with 4 and 8 shards

The eight-shard run measured 4.122 ms p99 and 5.950 ms max against the 8.33 ms budget. The four-shard run measured 7.321 ms p99 and 8.252 ms max. Physics reads `voxel.World` directly for both runs. The packet checksums and activity counters match across all three topologies.

---

## 3. `P3` Duel-Set & Packet Byte Budget Measurements

| Metric | 60 Hz Measured | 120 Hz Measured | Spec Budget | Status |
|---|---:|---:|---:|---|
| **UDP Wire Packet Size (min / avg / max)** | `1,180 / 1,198 / 1,200 B` | `1,180 / 1,198 / 1,200 B` | `≤ 1,200 B` | **PASS** |
| **Entities Packed / Packet** | **78** | **80** | `≥ 45` target | **PASS** |
| **`P3` Duel-Set Enemies / Tick** | **16 / 16** | **16 / 16** | `16` every tick | **PASS** |
| **Worst-Case Entity Age** | **24 ticks** | **25 ticks** | `≤ 30 ticks` | **PASS** |
| **Hot-Loop Allocations (`bound bytes 0`)** | **`0` refusals** | **`0` refusals** | `0 B` | **PASS** |
| **120 Hz Sharded Total p99** | — | **`4.122 ms` (8-shard)** | `< 8.33 ms` | **PASS** |

---

## 4. Cross-Target Determinism Gate (`determinism`)

- Seed `0x52414d53484f4f54`, `120` ticks @ `60 Hz` (254 physics characters + 16 Box3D crates on native `0.5 m` 32-chunk arena, 5,562 shots, 485 hits, 81 carves, 1,447 voxels carved, 16-viewer `hirsel.ai/netcode` packet stream, `max_wire_bytes = 1,200 B`, `alloc_failures = 0`):
- `state_sha256    = 5531c58b18fbf2c9e0c902d6ca1e6d3e0f47bc506d157e0c45ae56158eeaac72`
- `packet_sha256   = f22dde5e000d5e72b0776768bcfdc84db3e0609ab3ffb18edbc900dc0239abc1`
- `combined_sha256 = 2d377feb43fd823ada76206b36ef2ac1c2c2c95f7e749db7c78c2bd27c79f814`
- Verified byte-identical between dev (`hirsel test`) and LLVM `--release` builds and pinned in `determinism/determinism_laws.hirsel`. `state_sha256` covers `physics.hash_world_sha256` (bodies + characters) alongside player, projectile and chunk state.

## 5. Dedicated-socket loopback soak

The release server law opened 254 authenticated client sockets and exercised 12 ticks against a 120 Hz schedule. All 3,048 inputs arrived and all 3,048 snapshots decoded on their destination sockets. The largest datagram was 1,200 B, with zero drops and zero `bound bytes 0` refusals.

The live server missed its 8.33 ms tick budget. On shielded CPU 16, processing inputs, stepping the match and sending snapshots took 31.332 ms on average and 34.609 ms at worst. An instrumented run measured 4.8–7.4 ms for player movement, 21.1–25.8 ms for snapshot encoding and sealing, and 1.3–1.5 ms for UDP sends. The live match runs these stages serially. The sharded timings above measure the headless simulation.

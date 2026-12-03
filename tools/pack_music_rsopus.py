#!/usr/bin/env python3
"""Build a version 1 RSOP soundtrack from the seven Wave 2 Lyria masters."""

import argparse
import ctypes as c
import ctypes.util
import json
import math
from pathlib import Path
import struct
import subprocess
import tempfile
import wave

RATE, CHANNELS, FRAME, BITRATE = 48000, 2, 960, 64000
SOURCE_BPM = 116
BAR_PACKETS = round(60 * 4 * RATE / SOURCE_BPM / FRAME)
BPM_X100 = round(60 * 4 * RATE * 100 / FRAME / BAR_PACKETS)
BAR = BAR_PACKETS * FRAME
LOOP_BARS = 20
MASTERS = (
    "01-menu-works.wav", "02-patrol-skirmish.wav",
    "03-contested-assault.wav", "04-overtime-last100.wav",
)
CHILL = ("05-chill-lobby-sunlight.wav", "06-chill-deploy-overview.wav",
         "07-chill-postmatch-breeze.wav")


def ffmpeg(source, filters, *output):
    try:
        return subprocess.run(
            ["ffmpeg", "-nostdin", "-threads", "1", "-filter_threads", "1",
             "-hide_banner", "-i", str(source), "-af", filters, *output],
            check=True, capture_output=True,
        )
    except subprocess.CalledProcessError as error:
        raise RuntimeError(error.stderr.decode(errors="replace")) from error


def normalized_pcm(source, prepare):
    loudness = "loudnorm=I=-16:LRA=11:TP=-1.5"
    analysis = ffmpeg(source, f"{prepare},{loudness}:print_format=json", "-f", "null", "-")
    log = analysis.stderr.decode()
    stats = json.loads(log[log.rindex("{"):])
    measured = ":".join(
        f"measured_{key}={stats[f'input_{key}']}" for key in ("i", "lra", "tp", "thresh")
    )
    filters = f"{prepare},{loudness}:{measured}:offset={stats['target_offset']}:linear=true"
    return ffmpeg(source, filters, "-ar", str(RATE), "-ac", str(CHANNELS),
                  "-f", "f32le", "-").stdout


def write_stinger(path, victory):
    notes = (146.83, 220.0, 293.66, 369.99) if victory else (293.66, 261.63, 220.0, 146.83)
    pcm = bytearray()
    for i in range(6 * RATE):
        t = i / RATE
        left = right = 0.0
        for note, hz in enumerate(notes):
            age = t - note * 0.41
            if age < 0:
                break
            envelope = min(1.0, age / 0.035) * math.exp(-age * (1.05 - note * 0.13))
            phase = math.tau * hz * age
            tone = math.sin(phase) + 0.23 * math.sin(2 * phase) + 0.09 * math.sin(3 * phase)
            bell = 0.18 * math.sin(phase * 4.01) * math.exp(-age * 8)
            pan = (note - 1.5) * 0.09
            left += envelope * (tone + bell) * (1 - pan)
            right += envelope * (tone + bell) * (1 + pan)
        ending = min(1.0, (6 - t) / 0.16)
        pcm.extend(struct.pack("<hh", int(3600 * left * ending), int(3600 * right * ending)))
    with wave.open(str(path), "wb") as out:
        out.setparams((CHANNELS, 2, RATE, 0, "NONE", "not compressed"))
        out.writeframes(pcm)


class Opus:
    def __init__(self):
        library = ctypes.util.find_library("opus")
        if not library:
            raise RuntimeError("libopus is required")
        self.lib = c.CDLL(library)
        self.lib.opus_encoder_create.argtypes = [c.c_int, c.c_int, c.c_int, c.POINTER(c.c_int)]
        self.lib.opus_encoder_create.restype = c.c_void_p
        self.lib.opus_encoder_ctl.argtypes = [c.c_void_p, c.c_int]
        self.lib.opus_encoder_destroy.argtypes = [c.c_void_p]
        self.lib.opus_encode_float.argtypes = [
            c.c_void_p, c.POINTER(c.c_float), c.c_int, c.POINTER(c.c_ubyte), c.c_int,
        ]

    def encode(self, pcm, loop):
        status = c.c_int()
        enc = self.lib.opus_encoder_create(RATE, CHANNELS, 2049, c.byref(status))
        if not enc or status.value:
            raise RuntimeError(f"opus_encoder_create: {status.value}")
        try:
            for request, value in ((4002, BITRATE), (4006, 0), (4024, 3002)):
                if self.lib.opus_encoder_ctl(enc, request, c.c_int(value)):
                    raise RuntimeError(f"opus_encoder_ctl: {request}")
            if self.lib.opus_encoder_ctl(enc, 4027, c.byref(status)):
                raise RuntimeError("OPUS_GET_LOOKAHEAD failed")
            pre_skip = status.value
            # One silent packet gives the stingers a stable decoder start. For the stems,
            # padding by one bar minus lookahead puts the first downbeat at loop_start.
            prefix = (BAR if loop else FRAME) - pre_skip
            frame_bytes = FRAME * CHANNELS * 4
            pcm = bytes(prefix * CHANNELS * 4) + pcm
            pcm += bytes((-len(pcm)) % frame_bytes)
            output = (c.c_ubyte * 1275)()
            samples = c.c_float * (FRAME * CHANNELS)
            packets = []
            for offset in range(0, len(pcm), frame_bytes):
                frame = samples.from_buffer_copy(pcm, offset)
                size = self.lib.opus_encode_float(enc, frame, FRAME, output, len(output))
                if size <= 0:
                    raise RuntimeError(f"opus_encode_float: {size}")
                packets.append(bytes(output[:size]))
            return pre_skip, packets
        finally:
            self.lib.opus_encoder_destroy(enc)


def pack(music_dir, destination):
    opus = Opus()
    tracks, index, blob = bytearray(), bytearray(), bytearray()
    packet_count = 0
    with tempfile.TemporaryDirectory() as tmp:
        stingers = [Path(tmp) / name for name in ("victory.wav", "defeat.wav")]
        for path, victory in zip(stingers, (True, False)):
            write_stinger(path, victory)
        paths = [*(music_dir / name for name in MASTERS), *stingers,
                 *(music_dir / name for name in CHILL)]
        for track, path in enumerate(paths):
            loop = path not in stingers
            if loop:
                speed = (60 * 4 * RATE / SOURCE_BPM) / BAR
                duration = ((LOOP_BARS + 1) * BAR + FRAME) / RATE
                # Include a guard bar after the loop end for a transition on the seam.
                # Deploy Overview has a ten-bar near-silent introduction. Use
                # the body of the cue so it's audible during a short deploy screen.
                start = 10 * BAR / RATE if path.name == CHILL[1] else 0
                prepare = (f"atempo={speed:.10f},atrim=start={start:.9f}:duration={duration:.9f},"
                           "asetpts=PTS-STARTPTS")
            else:
                prepare = "anull"
            pcm = normalized_pcm(path, prepare)
            pre_skip, packets = opus.encode(pcm, loop)
            start, end = (BAR_PACKETS, (LOOP_BARS + 1) * BAR_PACKETS) if loop else (0, 0)
            if loop and len(packets) < end + BAR_PACKETS:
                raise ValueError(f"{path} is too short for {LOOP_BARS} bars of music")
            tracks.extend(struct.pack("<4H4I", track, int(loop), pre_skip, 0,
                                      packet_count, len(packets), start, end))
            for packet in packets:
                index.extend(struct.pack("<IHH", len(blob), len(packet), 0))
                blob.extend(packet)
            packet_count += len(packets)
    header = struct.pack("<4sHHIHHHHI16x", b"RSOP", 1, len(paths), RATE, CHANNELS, FRAME,
                         BPM_X100, BAR_PACKETS, packet_count)
    data = b"".join((header, tracks, index, blob))
    if len(data) >= 4_000_000:
        raise ValueError("RSOP pack exceeds the 4 MB asset budget")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)
    print(f"{destination}: {len(data):,} bytes, 7 loop stems + 2 stingers, {packet_count} packets")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("music_dir", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    pack(args.music_dir, args.output)

import json, os, subprocess, bisect, numpy as np, wave
F = '/home/claude/film'; G = f'{F}/gfx'; S = f'{F}/scenes'; os.makedirs(S, exist_ok=True)
FPS = 30
ENC = ['-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-r', str(FPS)]
d = json.load(open(f'{F}/timeline.json'))
ts = [t for t, _ in d['frames']]; fn = [f for _, f in d['frames']]
marks = dict(d['marks'])
caps = json.load(open(f'{F}/captions.json'))

def run(cmd, out):
    tmp = out[:-4] + '.tmp.mp4'
    r = subprocess.run(cmd + [tmp, '-y', '-loglevel', 'error'])
    assert r.returncode == 0, cmd
    os.replace(tmp, out)

def still(name, dur, out, fin=0.5, fout=0.5):
    vf = f'format=yuv420p,loop=-1:1,trim=duration={dur},fade=in:st=0:d={fin},fade=out:st={dur-fout}:d={fout}'
    run(['ffmpeg', '-framerate', str(FPS), '-i', f'{G}/card_{name}.png', '-vf', vf] + ENC, out)

def footage(i, out):
    c = caps[i]; a, b = marks[c['from']], marks[c['to']]
    hold = 1.4 if c['to'] == 'end' else 0
    n = int(((b - a) / c['speed'] + hold) * FPS)
    dur = n / FPS
    fades = []
    if i == 0: fades.append('fade=in:st=0:d=0.5')
    if i == len(caps) - 1: fades.append(f'fade=out:st={dur-0.6}:d=0.6')
    fc = (f'[0:v]scale=1536:864:flags=lanczos,pad=1920:1080:192:34,format=rgba[f];'
          f'[f][1:v]overlay=0:0,format=yuv420p' + (',' + ','.join(fades) if fades else '') + '[v]')
    tmp = out[:-4] + '.tmp.mp4'
    p = subprocess.Popen(['ffmpeg', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', str(FPS), '-i', '-',
                          '-i', f'{G}/hole{i}.png', '-filter_complex', fc, '-map', '[v]'] + ENC + [tmp, '-y', '-loglevel', 'error'],
                         stdin=subprocess.PIPE)
    for k in range(n):
        t = min(a + k / FPS * c['speed'], b)
        j = max(0, bisect.bisect_right(ts, t) - 1)
        p.stdin.write(open(fn[j], 'rb').read())
    p.stdin.close(); assert p.wait() == 0
    os.replace(tmp, out)
    return dur

plan = []
def add(path, dur): plan.append((path, dur))
still('title', 4.5, f'{S}/00.mp4', 0.8); add(f'{S}/00.mp4', 4.5)
still('problem', 4.2, f'{S}/01.mp4'); add(f'{S}/01.mp4', 4.2)
for i in range(len(caps)):
    out = f'{S}/1{i}.mp4'; add(out, footage(i, out))
for k, (name, dur) in enumerate([('phone', 4.6), ('privacy', 4.6), ('mac', 7.0), ('win', 7.0), ('outro', 5.5)]):
    out = f'{S}/2{k}.mp4'; still(name, dur, out, 0.5, 1.0 if name == 'outro' else 0.5); add(out, dur)

open(f'{S}/list.txt', 'w').write(''.join(f"file '{p}'\n" for p, _ in plan))
run(['ffmpeg', '-f', 'concat', '-safe', '0', '-i', f'{S}/list.txt', '-c', 'copy'], f'{F}/video_noaudio.mp4')
total = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f'{F}/video_noaudio.mp4']))

# soft synthesized pad: Cmaj7 - Am7 - Fmaj7 - G6, slow attack, gentle shimmer
sr = 44100; N = int(total * sr); t = np.arange(N) / sr
chords = [[261.63, 329.63, 392.0, 493.88], [220.0, 261.63, 329.63, 392.0], [174.61, 220.0, 261.63, 329.63], [196.0, 246.94, 293.66, 329.63]]
bar = 6.0; out = np.zeros(N)
for ci in range(int(total / bar) + 1):
    ch = chords[ci % 4]; s0 = int(ci * bar * sr); s1 = min(N, int((ci + 1) * bar * sr + 1.5 * sr))
    if s0 >= N: break
    tt = t[s0:s1] - ci * bar
    env = np.minimum(1, tt / 1.6) * np.minimum(1, np.maximum(0, (bar + 1.5 - tt) / 1.5))
    for f0 in ch:
        for det, amp in [(1.0, .5), (1.003, .3), (0.5, .25), (2.0, .06)]:
            out[s0:s1] += amp * env * np.sin(2 * np.pi * f0 * det * tt + det)
    # light bell on each bar
    bell = np.exp(-tt * 1.8) * np.sin(2 * np.pi * ch[-1] * 2 * tt) * 0.35
    out[s0:s1] += bell
lfo = 0.85 + 0.15 * np.sin(2 * np.pi * 0.11 * t)
out *= lfo
fade = np.minimum(1, t / 1.5) * np.minimum(1, (total - t) / 2.5)
out = out / np.max(np.abs(out)) * 0.32 * fade
st = np.stack([out, np.roll(out, int(0.012 * sr))], 1)
with wave.open(f'{F}/music.wav', 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr); w.writeframes((st * 32767).astype('<i2').tobytes())
os.makedirs('/mnt/user-data/outputs', exist_ok=True)
run(['ffmpeg', '-i', f'{F}/video_noaudio.mp4', '-i', f'{F}/music.wav', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart'],
    '/mnt/user-data/outputs/Shamil-Tutorial.mp4')
print('total', total)

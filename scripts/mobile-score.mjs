// Bake the web score for AVAudioPlayer and MediaPlayer. Run on macOS with node.
import { readFileSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
const source = readFileSync("src/audio.ts", "utf8");
const notes = name => JSON.parse(source.match(new RegExp("const " + name + " = ([^;]+);"))[1].replace(/,\s*]/g, "]"));
const melody = notes("melody"), roots = notes("roots");
const rate = 32000, dir = "shared/assets/audio";
mkdirSync(dir, { recursive: true });
function render(name, length, compose) {
  const samples = new Float32Array(Math.round(rate * length));
  function play(note, start, duration, level, bell = false) {
    const hz = 440 * 2 ** ((note - 69) / 12);
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate, a = 2 * Math.PI * hz * t;
      const tone = bell ? Math.sin(a) + .22 * Math.sin(2.01*a) + .12 * Math.sin(3.98*a) : Math.asin(Math.sin(a)) * .64;
      samples[(Math.round(rate * start) + i) % samples.length] += level * tone * Math.min(1,t/.012) * Math.exp(-7*t/duration);
    }
  }
  compose(play);
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8,4); wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24); wav.writeUInt32LE(rate*2,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write("data",36); wav.writeUInt32LE(wav.length-44,40);
  samples.forEach((v,i) => wav.writeInt16LE(Math.round(v*32767),44+2*i));
  const path = dir + "/" + name;
  writeFileSync(path+".wav",wav);
  if (length > 2) {
    execFileSync("afconvert", ["-f","m4af","-d","aac","-b","64000",path+".wav",path+".m4a"]);
    unlinkSync(path+".wav");
  }
}
for (const [name,beat] of Object.entries({ jingle:.266, twinkle:.303, spooky:.34 })) {
  const shift = n => name === "spooky" && [4,9,11].includes(n%12) ? n-1 : n;
  render(name,128*beat, play => {
    for (let i=0; i<128; i++) {
      const bar = (i>>3)%8, root = shift(roots[bar]), n = melody[bar][i%8], t = (i+i%2*.09)*beat;
      if (i%4 === 0) play(root + (i%8 ? 7 : 0),t,.9,.21);
      else if (i%2 === 0) { play(root+12,t,.44,.09); play(root+19,t,.32,.06); }
      if (n) play(shift(n),t,1.15,.118,true);
      else if (i>=64) play(root+24+(i%2 ? 7 : 0),t,.5,.09);
    }
  });
}
for (const [name,seq] of Object.entries({jump:[65,77],wave:[76,79,81],star:[72,76,79,84,88]})) {
  render(name,.45+seq.length*.08, play => seq.forEach((n,i)=>play(n,i*.08,.45,.29,true)));
}

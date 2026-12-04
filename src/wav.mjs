const text = (data,at,length) => String.fromCharCode(...new Uint8Array(data.buffer, data.byteOffset+at,length));
const dataSize = 480000;

function validRate(rate) {
  return Number.isInteger(rate) && rate >= 8000 && rate <= 48000;
}

export function readWav(buffer) {
  const data = new DataView(buffer);
  if (data.byteLength < 44 || text(data,0,4) !== 'RIFF' || text(data,8,4) !== 'WAVE' || data.getUint32(4,true)+8 !== data.byteLength) {
    throw new Error('This file does not contain a complete WAV container.');
  }
  let format, payload;
  for (let offset = 12; offset < data.byteLength;) {
    if (offset + 8 > data.byteLength) throw new Error('The WAV chunk header is incomplete.');
    const kind = text(data,offset,4);
    const bytes = data.getUint32(offset+4,true);
    const begin = offset + 8;
    const next = begin + bytes + (bytes % 2);
    if (next > data.byteLength) throw new Error('A WAV chunk is larger than the file.');
    if (kind === 'fmt ') {
      if (format || bytes < 16) throw new Error('Invalid PCM format chunk.');
      format = {encoding:data.getUint16(begin,true), channels:data.getUint16(begin+2,true), rate:data.getUint32(begin+4,true),
        byteRate:data.getUint32(begin+8,true), width:data.getUint16(begin+14,true), align:data.getUint16(begin+12,true)};
    } else if (kind === 'data') {
      if (payload) throw new Error('Choose a WAV with one PCM data chunk.');
      payload = {begin,bytes};
    }
    offset = next;
  }
  if (!format || !validRate(format.rate) || format.encoding !== 1 || format.channels !== 1 || format.width !== 16 ||
      format.align !== 2 || format.byteRate !== format.rate*2) {
    throw new Error('Choose a mono 16-bit PCM WAV between 8 and 48 kHz.');
  }
  if (!payload?.bytes || payload.bytes % 2 || payload.bytes/2 > dataSize) throw new Error('The recording has an unsafe or incomplete sample count.');
  const pcm = new Float64Array(payload.bytes / 2);
  for (let i=0; i<pcm.length; i++) pcm[i] = data.getInt16(payload.begin + 2*i,true)/32768;
  return {rate:format.rate,pcm};
}

export function writeWav(rate,pcm) {
  if (!validRate(rate) || !Number.isInteger(pcm.length) || !pcm.length || pcm.length > dataSize) throw new Error('Invalid PCM output.');
  const buffer = new ArrayBuffer(44 + pcm.length*2);
  const data = new DataView(buffer);
  const put = (at,label)=>[...label].forEach((value,index)=>data.setUint8(at+index,value.charCodeAt(0)));
  put(0,'RIFF'); data.setUint32(4,buffer.byteLength-8,true); put(8,'WAVE');
  put(12,'fmt '); data.setUint32(16,16,true); data.setUint16(20,1,true); data.setUint16(22,1,true);
  data.setUint32(24,rate,true); data.setUint32(28,rate*2,true); data.setUint16(32,2,true); data.setUint16(34,16,true);
  put(36,'data'); data.setUint32(40,pcm.length*2,true);
  for (let i=0;i<pcm.length;i++) {
    if (!Number.isFinite(pcm[i])) throw new Error('The output contains an invalid sample.');
    data.setInt16(44+2*i,Math.min(32767,Math.max(-32768,Math.round(pcm[i]*32768))),true);
  }
  return buffer;
}

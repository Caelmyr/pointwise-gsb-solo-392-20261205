export function transform(real, imag, inverse=false) {
  const length = real.length;
  if (length !== imag.length || length < 2 || (length & (length - 1))) throw new Error('FFT needs matching power-of-two buffers.');
  for (let i=1,j=0;i<length;i++) {
    let bit=length>>1;
    while (j & bit) {j ^= bit; bit >>= 1;}
    j ^= bit;
    if (i<j) {
      [real[i],real[j]]=[real[j],real[i]];
      [imag[i],imag[j]]=[imag[j],imag[i]];
    }
  }
  for (let size=2;size<=length;size*=2) {
    const angle=(inverse ? 2 : -2)*Math.PI/size;
    const half=size/2;
    for (let j=0;j<half;j++) {
      const c=Math.cos(j*angle);
      const s=Math.sin(j*angle);
      for(let left=j;left<length;left+=size) {
        const right=left+half;
        const rp=real[right]*c-imag[right]*s;
        const ip=real[right]*s+imag[right]*c;
        real[right]=real[left]-rp;
        imag[right]=imag[left]-ip;
        real[left]+=rp;
        imag[left]+=ip;
      }
    }
  }
  if(inverse) for(let i=0;i<length;i++) {real[i]/=length; imag[i]/=length;}
  return {real,imag};
}

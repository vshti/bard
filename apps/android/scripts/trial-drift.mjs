import {readFileSync} from 'node:fs';
for(const f of process.argv.slice(2)){const j=JSON.parse(readFileSync(f));let a,s0,out=[];
for(const l of j.looks){if(l.plays&&a?.plays&&l.bookId===a.bookId){const d=(l.ms-a.ms)-(l.atMs-a.atMs)*l.speed;if(Math.abs(d)>250)out.push(`${((a.atMs-s0)/1000).toFixed(0)}s:${Math.round(d)}(from ${l.from})`)}else if(l.plays)s0=l.atMs;a=l}
console.log(j.name.padEnd(15),j.result,out.join(' '))}

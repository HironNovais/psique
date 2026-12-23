import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { appendFile, link, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'

// An independently held 256-bit backup key protects the complete archive,
// including typed health values and the installation keys. No key is stored
// in a backup envelope; the existing installation key is NOT the backup key.
const magic=Buffer.from('PSIQBK01','ascii')
const headerSize=magic.length+12,tagSize=16
const keyCheck=(key:Buffer)=>{if(key.length!==32)throw new Error('Chave de backup inválida.')}
const temp=(destination:string)=>destination+'.part-'+randomUUID()
export async function sealBackup(source:string,destination:string,key:Buffer){
  keyCheck(key);const file=temp(destination),nonce=randomBytes(12),header=Buffer.concat([magic,nonce]),cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(header)
  try{
    await writeFile(file,header,{flag:'wx',mode:0o600})
    await pipeline(createReadStream(source),cipher,createWriteStream(file,{flags:'a'}))
    await appendFile(file,cipher.getAuthTag())
    await link(file,destination) // atomically publish, never replace a previous backup
  }finally{await rm(file,{force:true})}
}
export async function openBackup(source:string,destination:string,key:Buffer){
  keyCheck(key);const file=temp(destination),fd=await open(source,'r')
  try{
    const size=(await fd.stat()).size
    if(size<headerSize+tagSize)throw new Error('Cópia incompatível.')
    const header=Buffer.alloc(headerSize),tag=Buffer.alloc(tagSize)
    if((await fd.read(header,0,header.length,0)).bytesRead!==header.length||!header.subarray(0,magic.length).equals(magic)||(await fd.read(tag,0,tag.length,size-tagSize)).bytesRead!==tag.length)throw new Error('Cópia incompatível.')
    const cipher=createDecipheriv('aes-256-gcm',key,header.subarray(magic.length));cipher.setAAD(header);cipher.setAuthTag(tag)
    await writeFile(file,Buffer.alloc(0),{flag:'wx',mode:0o600})
    if(size===headerSize+tagSize)await appendFile(file,cipher.final())
    else await pipeline(fd.createReadStream({start:headerSize,end:size-tagSize-1,autoClose:false}),cipher,createWriteStream(file,{flags:'a'}))
    // Only a fully authenticated plaintext is made available at the requested path.
    await link(file,destination)
  }finally{await fd.close();await rm(file,{force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [action,source,destination,...extra]=process.argv.slice(2),keyFile=process.env.PSIQUE_BACKUP_KEY_FILE
    if(!keyFile||!source||!destination||extra.length||!['seal','open'].includes(action))throw new Error('Parâmetros inválidos.')
    const info=await stat(keyFile)
    if(!info.isFile()||(info.mode&0o077)!==0||info.size!==32)throw new Error('Chave de backup inválida.')
    const key=await readFile(keyFile)
    try{await (action==='seal'?sealBackup:openBackup)(source,destination,key)}finally{key.fill(0)}
  }catch{console.error('Não foi possível processar a cópia protegida. Confira a chave, os caminhos e as permissões. Nenhum destino anterior foi substituído.');process.exitCode=1}
}

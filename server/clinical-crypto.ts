import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto'

// Separation from other uses of the installation key. Encrypt textual clinical
// details with per-cell authenticated scope; swapping ciphertext across columns,
// appointments or subjects invalidates their authentication tags. Numeric and
// constrained categorical data still require encrypted database/backup volumes.
export function clinicalCrypto(master:Buffer) {
  if(master.length!==32) throw new Error('Chave de instalação inválida.')
  const key=createHmac('sha256',master).update('psique:clinical:narratives:v1').digest()
  const mac=createHmac('sha256',master).update('psique:clinical:requests:v1').digest()
  return {
    seal(text:string|null,aad:string){
      if(text===null) return null
      const nonce=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,nonce)
      cipher.setAAD(Buffer.from(aad))
      return Buffer.concat([Buffer.from([1]),nonce,cipher.update(text,'utf8'),cipher.final(),cipher.getAuthTag()])
    },
    open(raw:unknown,aad:string){
      if(raw==null)return null
      const data=Buffer.isBuffer(raw)?raw:typeof raw==='string'&&raw.startsWith('\\x')?Buffer.from(raw.slice(2),'hex'):Buffer.alloc(0)
      if(data.length<29||data[0]!==1)throw new Error('Registro protegido indisponível.')
      const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(1,13))
      decipher.setAAD(Buffer.from(aad))
      decipher.setAuthTag(data.subarray(data.length-16))
      return Buffer.concat([decipher.update(data.subarray(13,data.length-16)),decipher.final()]).toString('utf8')
    },
    hash(value:unknown){return createHmac('sha256',mac).update(JSON.stringify(value)).digest('hex')},
  }
}
export type Crypto=ReturnType<typeof clinicalCrypto>

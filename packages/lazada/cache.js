// Store validated SKU snapshots only; a cache hit is never a new observation.
export class ProductCache {
 constructor({ttl=5000,maxEntries=100,maxBytes=8388608}={}){Object.assign(this,{ttl,maxEntries,maxBytes});this.entries=new Map();this.bytes=0;this.hits=0;this.misses=0;}
 remove(key){const entry=this.entries.get(key);if(entry){this.bytes-=entry.bytes;this.entries.delete(key);}}
 get(key){const entry=this.entries.get(key);if(!entry||entry.expires<=Date.now()){this.remove(key);this.misses++;return null;}this.hits++;this.entries.delete(key);this.entries.set(key,entry);return entry.data;}
 set(key,data){this.remove(key);const bytes=Buffer.byteLength(JSON.stringify(data));if(bytes>this.maxBytes)return;for(const [id,entry] of this.entries)if(entry.expires<=Date.now())this.remove(id);while(this.entries.size>=this.maxEntries||this.bytes+bytes>this.maxBytes)this.remove(this.entries.keys().next().value);this.entries.set(key,{data,bytes,expires:Date.now()+this.ttl});this.bytes+=bytes;}
 clear(){this.entries.clear();this.bytes=0;}
 status(){return {hits:this.hits,misses:this.misses,hitRate:this.hits/Math.max(1,this.hits+this.misses),entries:this.entries.size,bytes:this.bytes,ttlMs:this.ttl};}
}

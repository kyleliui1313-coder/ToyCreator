export function createStoredSettings<T extends Record<string,unknown>>(
  storageKey:string,
  defaults:T,
  normalize:(raw:Partial<T>)=>T,
){
  return {
    read():T{
      try{return normalize(JSON.parse(localStorage.getItem(storageKey)??'{}') as Partial<T>)}
      catch{return {...defaults}}
    },
    write(value:T){
      localStorage.setItem(storageKey,JSON.stringify(value));
    },
  };
}

export const pickKey=<K extends string>(value:unknown,table:Record<K,unknown>,fallback:K):K=>
  typeof value==='string'&&value in table?value as K:fallback;

export const pickBool=(value:unknown,fallback:boolean)=>typeof value==='boolean'?value:fallback;

export const pickNum=(value:unknown,min:number,max:number,fallback:number)=>
  typeof value==='number'&&Number.isFinite(value)?Math.min(max,Math.max(min,value)):fallback;

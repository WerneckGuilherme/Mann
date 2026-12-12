import { readJsonBounded } from '../infrastructure/response.js';
export type GeocodingResult={id:string;displayName:string;lat:number;lon:number};
export type AdministrativeLocation={city?:string;region?:string;country?:string};
type NominatimItem={place_id?:number;display_name?:string;lat?:string;lon?:string;address?:{city?:string;town?:string;village?:string;municipality?:string;state?:string;region?:string;country?:string}};
import { BoundedCache } from '../infrastructure/cache.js';
import { nominatimRequest } from '../infrastructure/external.js';
const reverseCache = new BoundedCache<AdministrativeLocation | null>(512, 1024 * 1024, 24 * 60 * 60_000);
const searchCache = new BoundedCache<GeocodingResult[]>(128, 2 * 1024 * 1024, 24 * 60 * 60_000);
const pending = new Map<string, Promise<unknown>>();
function once<T>(key: string, task: () => Promise<T>): Promise<T> {
 const existing = pending.get(key) as Promise<T> | undefined;
 if (existing) return existing;
 const promise = task().finally(() => pending.delete(key)); pending.set(key, promise); return promise;
}
export async function searchLocations(query:string):Promise<GeocodingResult[]>{
 const normalized=query.trim().toLowerCase(); const cached=searchCache.get(normalized);if(cached)return cached;
 return once('search:'+normalized,async()=>{
 const base=process.env.NOMINATIM_BASE_URL??'https://nominatim.openstreetmap.org';const url=base.replace(/\/$/,'')+'/search?format=jsonv2&limit=5&q='+encodeURIComponent(query.trim());
 const response=await nominatimRequest(url);
 if(!response.ok)throw new Error('Geocoder returned HTTP '+response.status+'.');const items=await readJsonBounded<NominatimItem[]>(response, 512 * 1024);if(!Array.isArray(items))throw new Error('Geocoder returned an invalid response.');
 const results=items.flatMap((item,index)=>{const lat=Number(item.lat),lon=Number(item.lon);return Number.isFinite(lat)&&Number.isFinite(lon)?[{id:String(item.place_id??index),displayName:item.display_name??'Unnamed location',lat,lon}]:[];});
 searchCache.set(normalized,results);return results;
 });
}
export async function reverseGeocode(latitude:number,longitude:number):Promise<AdministrativeLocation|null>{
 const base=process.env.NOMINATIM_BASE_URL??'https://nominatim.openstreetmap.org';const key=latitude.toFixed(3)+','+longitude.toFixed(3);const cached=reverseCache.get(key);if(cached!==undefined)return cached;
 return once('reverse:'+key,async()=>{
 const url=base.replace(/\/$/,'')+'/reverse?format=jsonv2&zoom=10&lat='+encodeURIComponent(latitude)+'&lon='+encodeURIComponent(longitude);
 try{const response=await nominatimRequest(url);if(!response.ok)throw new Error('Reverse geocoder returned HTTP '+response.status+'.');
  const item=await readJsonBounded<NominatimItem>(response, 512 * 1024);const address=item.address;const value=address?{city:address.city??address.town??address.village??address.municipality,region:address.state??address.region,country:address.country}:null;reverseCache.set(key,value);return value;
 }catch{return null;}
 });
}

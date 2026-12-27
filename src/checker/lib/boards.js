// ATS endpoint patterns and normalized fields adapted from Steadfeed ATS Job Board Monitor.
// This extractor keeps raw compensation arrays rather than the monitor's first-range-only projection.
import { plain } from './pay.js';
import { toIso, normWorkplace, uniqStrings } from './text.js';
import { inferredCountries } from './filters.js';
export function endpoints(b) {
    const slug=encodeURIComponent(b.slug);
    if(b.ats==='greenhouse') return {list:`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`,detail:id=>`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${encodeURIComponent(id)}?pay_transparency=true`};
    if(b.ats==='lever')return {list:`https://${b.region==='eu'?'api.eu.lever.co':'api.lever.co'}/v0/postings/${slug}?mode=json`};
    return {list:`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`};
}
export function normalizeJob(b,raw) {
    const gh=b.ats==='greenhouse',lever=b.ats==='lever';
    const locations=uniqStrings(gh?[raw.location?.name,...(raw.offices??[]).map(o=>o.location||o.name)]:lever?[...(raw.categories?.allLocations??[]),raw.categories?.location]:[raw.location,...(raw.secondaryLocations??[]).map(l=>l.location)]);
    let workplace=normWorkplace(raw.workplaceType,{remote:raw.isRemote});
    if(!workplace)workplace=/\bhybrid\b/i.test(locations.join(' '))?'hybrid':/\bremote\b/i.test(locations.join(' '))?'remote':null;
    const description=gh?plain(raw.content):lever?plain([raw.openingPlain,raw.descriptionBodyPlain??raw.descriptionPlain,...(raw.lists??[]).map(l=>`${l.text}\n${l.content}`),raw.additionalPlain??raw.additional].filter(Boolean).join('\n')):plain(raw.descriptionPlain??raw.descriptionHtml);
    const title=gh?raw.title:lever?raw.text:raw.title;
    if(raw.id==null||typeof title!=='string'||!title.trim())throw new Error('ATS feed contains a job without a valid id/title; refusing misleading output.');
    const jobUrl=gh?raw.absolute_url:lever?raw.hostedUrl:raw.jobUrl;
    if(typeof jobUrl!=='string'||!/^https:\/\//.test(jobUrl))throw new Error('ATS feed contains a job without an HTTPS job URL.');
    return {recordType:'job',company:b.company??raw.company_name??b.slug,companySlug:b.slug,title:title.trim(),jobId:String(raw.id),locations,countries:inferredCountries(locations,lever?raw.country:null),remote:workplace==='remote'?true:workplace?false:null,workplaceType:workplace,atsSource:b.ats,atsRegion:b.region,jobUrl,postedAt:toIso(gh?raw.first_published:lever?raw.createdAt:raw.publishedAt),updatedAt:toIso(raw.updated_at??raw.updatedAt),description};
}
export async function fetchBoard(b,get) {
    const ep=endpoints(b);
    if(b.ats==='lever') {
        const raws=[],seen=new Set();
        for(let skip=0;skip<20000;skip+=100) {
            const {status,data}=await get(`${ep.list}&skip=${skip}&limit=100`);
            if(status===404||status===410)throw new Error(`Board unavailable (HTTP ${status}).`);
            if(!Array.isArray(data))throw new Error('Unexpected Lever response; expected an array.');
            for(const r of data)if(!seen.has(r.id)){seen.add(r.id);raws.push(r);}
            if(data.length<100)return {raws,feedTruncated:false};
            if(data.length&&raws.length===0)throw new Error('Lever feed could not be paginated.');
        }
        return {raws,feedTruncated:true};
    }
    const {status,data}=await get(ep.list);
    if(status===404||status===410)throw new Error(`Board unavailable (HTTP ${status}).`);
    if(!data||!Array.isArray(data.jobs))throw new Error('Unexpected ATS response; expected jobs array.');
    const seen=new Set();
    return {raws:data.jobs.filter(j=>j.isListed!==false).filter(j=>{if(seen.has(j.id))return false;seen.add(j.id);return true;}),feedTruncated:false};
}

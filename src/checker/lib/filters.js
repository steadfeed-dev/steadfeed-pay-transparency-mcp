import { ISO_COUNTRIES } from './validate.js';
const names=new Intl.DisplayNames(['en'],{type:'region'});
const aliases={US:['United States','US','USA','U.S.','U.S.A.'],GB:['United Kingdom','UK','U.K.'],AE:['UAE'],KR:['South Korea'],CZ:['Czechia','Czech Republic']};
const states='Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia'.split('|');
const stateCodes='AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' ');
const countryMatchers=[...ISO_COUNTRIES].filter(c=>c!=='GE').map(c=>[c,[names.of(c),...(aliases[c]??[])]]);
function literal(hay,needle) { const n=needle.toLowerCase(); const s=hay.toLowerCase(); let at=s.indexOf(n); while(at>=0) {if((at===0||!/[a-z0-9]/i.test(s[at-1]))&&(at+n.length===s.length||!/[a-z0-9]/i.test(s[at+n.length])))return true;at=s.indexOf(n,at+1);} return false; }
export function inferredCountries(locations, explicit) {
    const out=new Set();
    if(explicit&&/^[A-Z]{2}$/.test(explicit))out.add(explicit);
    const text=locations.join(' | ');
    for(const [c,labels] of countryMatchers) {
        if(labels.some(n=>literal(text,n)))out.add(c);
    }
    // State codes only after a comma, not arbitrary two-letter substrings.
    if(states.some(s=>s!=='Georgia'&&literal(text,s))||stateCodes.some(s=>new RegExp(`,\\s*${s}(?:\\b|$)`,'i').test(text)))out.add('US');
    return [...out];
}
export function matches(job,input) {
    if(input.remoteOnly && job.remote!==true)return false;
    if(input.locations.length&&!input.locations.some(l=>job.locations.some(v=>literal(v,l))))return false;
    if(input.countries.length&&!input.countries.some(c=>job.countries.includes(c)))return false;
    if(input.titleKeywords.length&&!input.titleKeywords.some(t=>job.title.toLowerCase().includes(t.toLowerCase())))return false;
    return true;
}

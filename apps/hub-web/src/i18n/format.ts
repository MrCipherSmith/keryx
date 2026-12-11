/**
 * One formatter per locale. Reasoned, not measured: a formatter is built from locale data and then
 * reused, and a list formats one date per row.
 *
 * A formatter keeps the time zone it was built in. A device may change zone while the installed
 * application stays open in the background, so the formatters are dropped whenever the page comes
 * back to the front: the next date is formatted in the zone of that moment.
 */
const formatters=new Map<string,Intl.DateTimeFormat>();
if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')formatters.clear();});
function formatterFor(locale:string){let formatter=formatters.get(locale);if(!formatter){formatter=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});formatters.set(locale,formatter);}return formatter;}
export function formatDate(value:string,language:string){const date=new Date(value);return Number.isNaN(date.getTime())?value:formatterFor(language==='ru'?'ru-RU':'en-GB').format(date);}

/** One formatter per locale: building an Intl.DateTimeFormat costs far more than using one, and a list formats a date per row. */
const formatters=new Map<string,Intl.DateTimeFormat>();
function formatterFor(locale:string){let formatter=formatters.get(locale);if(!formatter){formatter=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'});formatters.set(locale,formatter);}return formatter;}
export function formatDate(value:string,language:string){const date=new Date(value);return Number.isNaN(date.getTime())?value:formatterFor(language==='ru'?'ru-RU':'en-GB').format(date);}

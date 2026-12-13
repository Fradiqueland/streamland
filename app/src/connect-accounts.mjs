import crypto from 'node:crypto';
import {destinations} from '../public/channel-guide.js';

function facebookPageId(address) {
  let url;
  try { url=new URL(address); } catch { return ''; }
  if (!['https:','http:'].includes(url.protocol) || !['facebook.com','www.facebook.com','m.facebook.com'].includes(url.hostname) || url.port || url.username || url.password) return '';
  if (url.pathname==='/profile.php') {
    const ids=url.searchParams.getAll('id');
    return ids.length===1 && /^\d+$/.test(ids[0]) ? ids[0] : '';
  }
  return /^\/(\d+)\/?$/.exec(url.pathname)?.[1] || '';
}

export async function connectAccounts(item, studio, publication, request, signal) {
  const platform=item.provider, result={connected:0,ready:0,failed:0};
  const facebook = platform === 'Facebook';
  if (facebook) Object.assign(result,{discovered:item.accounts.length,needsAuthorization:0});
  for (const account of item.accounts) {
    signal.throwIfAborted();
    try {
      const channels=studio.store.data.channels;
      const bound=channels.find(c=>c.platform===platform && publication.identity(c)?.id===account.id);
      const matches=channels.filter(c=>c.platform===platform && !publication.identity(c) &&
        ((account.channelUrl && c.channelUrl===account.channelUrl) ||
          (facebook && ((account.alternatePageUrl && c.channelUrl===account.alternatePageUrl) || facebookPageId(c.channelUrl)===account.id))));
      const existing=bound || (matches?.length===1 ? matches[0] : null);
      const base=account.name.trim().slice(0,100) || platform;
      let name=existing?.name || base;
      for(let n=2;channels.some(c=>c.id!==existing?.id && c.name.toLowerCase()===name.toLowerCase());n++) {
        const suffix=' ('+n+')'; name=base.slice(0,100-suffix.length)+suffix;
      }
      const fields={platform,name,channelUrl:existing?.channelUrl || account.channelUrl || '',producerUrl:existing?.producerUrl || destinations[platform][0]};
      const before=studio.store.data.channels;
      const id=existing?.id || studio.saveChannel({...fields,url:'',key:''},undefined,{authorizedAccount:true});
      try {
        // Meta can list a Page without granting publication access. Keep its
        // channel, and preserve any existing authorization for the same Page.
        if (!facebook || account.pageToken) {
          const credentials = facebook ? {accessToken:account.pageToken} : {};
          publication.put({id,platform},{id:account.id,name:account.name,...credentials,generation:crypto.randomUUID()});
        } else if (!bound) {
          const stored = publication.account('Facebook',account.id);
          if (stored?.accessToken) publication.bind({id,platform},account.id);
        }
      } catch (error) {
        if (!existing) studio.store.update(s=>{s.channels=before;});
        throw error;
      }
      const ingest=account.url && account.key ? {url:account.url,key:account.key} : null;

      signal.throwIfAborted();
      const current=studio.store.data.channels.find(c=>c.id===id);
      const identity = current && publication.identity(current);
      if (!current || (identity?.id !== account.id && (!facebook || account.pageToken || identity))) { result.failed++; continue; }
      result.connected++;
      item.firstChannelId ??= id;
      if (ingest && !(facebook && existing?.secret) && !studio.busyChannel(id) && (!current.secret || (current.secret===existing?.secret && (current.url!==ingest.url || studio.vault.decrypt(current.secret)!==ingest.key)))) {
        try { studio.saveChannel({...current,...ingest},id); } catch { /* Keep the existing channel if the provider returned an invalid encoder destination. */ }
      }
      const token = facebook && identity && publication.account('Facebook',identity.id)?.accessToken;
      if (studio.store.data.channels.find(c=>c.id===id)?.secret || token) result.ready++;
      else if (facebook) result.needsAuthorization++;
    } catch (error) {
      if (signal.aborted) throw error;
      result.failed++;
    }
  }
  return result;
}

import { AppError } from './errors.mjs';

export function normalizeGroupName(value) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new AppError('Introduza um nome de grupo válido (até 100 caracteres).');
  }
  return name;
}

export function groupNameKey(name) {
  return name.normalize('NFC').toLowerCase();
}

export function validateChannelGroups(value = []) {
  if (!Array.isArray(value)) throw new AppError('A lista de grupos de canais é inválida.');
  const ids = new Set(), names = new Set();
  return value.map(group => {
    const id = group?.id;
    if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id) || Object.hasOwn(Object.prototype, id) || ids.has(id)) {
      throw new AppError('A lista de grupos de canais é inválida.');
    }
    const name = normalizeGroupName(group.name);
    const key = groupNameKey(name);
    if (names.has(key)) throw new AppError('Já existe um grupo com esse nome.');
    ids.add(id);
    names.add(key);
    return { id, name };
  });
}

export function resolveChannelGroup(groups, groupId) {
  if (groupId == null || groupId === '') return '';
  const found = groups instanceof Set ? groups.has(groupId) : groups.some(group => group.id === groupId);
  if (!found) {
    throw new AppError('Grupo de canais não encontrado.', 404);
  }
  return groupId;
}

export function assignChannelsToGroup(channels, ids, groupId) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id)) {
    throw new AppError('Escolha pelo menos um destino.');
  }
  const wanted = new Set(ids);
  const selected = channels.filter(channel => wanted.has(channel.id));
  if (selected.length !== wanted.size) throw new AppError('Canal não encontrado.', 404);
  for (const channel of selected) channel.groupId = groupId;
  return selected.length;
}

export function validateVideoGroups(groups, mediaIds) {
  return validateChannelGroups(groups).map((group,index)=>{
    const ids=groups[index].mediaIds;
    if (!Array.isArray(ids) || ids.some(id=>!mediaIds.has(id))) throw new AppError('Grupo de vídeos inválido.');
    return {...group, mediaIds:[...new Set(ids)]};
  });
}

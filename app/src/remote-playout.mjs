import { encodingArgs } from './encoding.mjs';
import { hasOverlays, overlayArguments, overlayDefaults } from './overlays.mjs';
import { appendProgramOutput } from './program-output.mjs';
import { AppError } from './errors.mjs';
import { remoteReadFailure } from './remote-sources.mjs';

// Normalize each clip once. Only the transport-stream pipe crosses clip boundaries,
// so the RTMP connection and its codec parameters remain stable throughout the queue.
export function programEncoding(context, quality, media, preserveInput = false) {
  const encoding = context.encoding ? {...context.encoding, copy:false} : null;
  const encoded = encodingArgs(encoding, quality, media);
  if (preserveInput) {
    const fps = media[0].fps || encoded.profile.fps;
    encoded.profile.fps = fps;
    encoded.args[encoded.args.indexOf('-vf') + 1] = 'pad=ceil(iw/2)*2:ceil(ih/2)*2';
    encoded.args[encoded.args.indexOf('-g') + 1] = String(Math.max(1, Math.round(fps * 2)));
  }
  return encoded;
}

export function addProgramFilters(args, encoded, context, directory, quality) {
  const overlays = context.overlays || overlayDefaults;
  const output = [...encoded.args];
  if (!hasOverlays(overlays)) {
    appendProgramOutput(args, output, quality, encoded.profile.aspect);
    return;
  }
  const filter = output.indexOf('-vf');
  const inputs = args.filter(value => value === '-i').length;
  const plan = overlayArguments(overlays, directory, quality, encoded.profile.aspect, output[filter + 1], inputs);
  output.splice(filter, 2);
  output[output.indexOf('0:v:0')] = '[' + plan.output + ']';
  args.push(...plan.inputs);
  appendProgramOutput(args, output, quality, encoded.profile.aspect, plan.filter);
}

function clipArguments({item, inputs, offset, elapsed, duration, context, directory, quality, preserveInput}) {
  const args = ['-hide_banner','-loglevel',item.source?'warning':'error','-nostdin','-xerror'];
  for (const input of inputs) {
    if (item.source) {
      // A seekable HTTP relay may close mid-track. Resume from the last byte
      // without restarting the RTMP output or replaying a non-seekable source.
      args.push('-protocol_whitelist','http,tcp','-format_whitelist','mov,matroska,webm',
        '-rw_timeout','15000000','-reconnect','1','-reconnect_on_network_error','1',
        '-reconnect_delay_max','4');
    } else {
      args.push('-protocol_whitelist','file,pipe');
    }
    if (offset > 0) args.push('-ss', offset.toFixed(6));
    args.push('-i',input);
  }
  const encoded = programEncoding(context, quality, [item], preserveInput);
  // SMPTE 302M carries lossless PCM in MPEG-TS. One AAC encoder in the final
  // process avoids introducing extra AAC priming or overlapping packets at cuts.
  encoded.args[encoded.args.indexOf('-c:a') + 1] = 's302m';
  encoded.args.splice(encoded.args.indexOf('-b:a'), 2, '-strict', '-2');
  if (inputs.length === 2) {
    encoded.args[encoded.args.indexOf('0:a:0')] = '1:a:0';
  } else if (encoded.needsSilence) {
    args.push('-f','lavfi','-i','anullsrc=r=48000:cl=stereo');
  }
  addProgramFilters(args, encoded, context, directory, quality);
  // Encoding silence past the end of a short audio track keeps the entire video.
  // Adjacent clips use one output clock, including after a seek or loop restart.
  args.push('-af','apad','-t',duration.toFixed(6),'-bf','0','-output_ts_offset',elapsed.toFixed(6),
    '-mpegts_flags','+initial_discontinuity','-mpegts_copyts','1','-muxpreload','0','-muxdelay','0','-f','mpegts','pipe:1');
  return args;
}

export function feedRemoteQueue({sink, command, spawnProcess, remoteSources, context, directory, playlist,
  media, position, preserveInput, limit = Infinity, onError}) {
  let cancelled = false, producer = null, endLookup = null;
  function readInputs(item) {
    if (!item.source) return Promise.resolve([item.path]);
    // A shared yt-dlp resolution may outlive a stopped job. Release this feeder
    // immediately; another output or pending import can still use that lookup.
    return new Promise((resolve, reject) => {
      endLookup = () => resolve(null);
      Promise.resolve().then(() => remoteSources.inputs(item)).then(resolve,reject);
    }).finally(() => { endLookup = null; });
  }
  const cancel = () => {
    cancelled = true;
    endLookup?.();
    if (producer) {
      producer.stdout.unpipe(sink);
      producer.stdout.resume();
      producer.kill('SIGKILL');
    }
    if (!sink.destroyed && !sink.writableEnded) sink.end();
  };
  sink.once('error', cancel);
  sink.once('close', cancel);

  const run = async () => {
    let index = position.index, offset = position.offset, elapsed = 0, retriedSelection = false;
    try {
      while (!cancelled && elapsed < limit) {
        const item = media[index];
        const duration = Math.min(limit - elapsed, item.duration - offset);
        const frameDuration = 1 / (item.fps || 30);
        if (duration > 0.000001 && !(offset > 0 && duration < frameDuration)) {
          const inputs = await readInputs(item);
          if (cancelled) return;
          const args = clipArguments({item, inputs, offset, elapsed, duration, context, directory,
            quality:playlist.quality, preserveInput});
          const child = spawnProcess(command, args, {shell:false, windowsHide:true, stdio:['ignore','pipe','pipe']});
          producer = child;
          const retrySelection = await new Promise((resolve, reject) => {
            let details = '', failedToSpawn = false, wroteBytes = false;
            child.stdout.once('data', () => { wroteBytes = true; });
            child.on('error', () => { failedToSpawn = true; });
            child.stderr.on('data', chunk => { details = (details + chunk.toString()).slice(-1500); });
            child.on('close', code => {
              producer = null;
              if (cancelled || (code === 0 && !failedToSpawn)) resolve();
              else if (failedToSpawn) reject(new AppError('Não foi possível iniciar o FFmpeg. Verifique as definições.'));
              else if (!retriedSelection && !wroteBytes && /(?:HTTP error|Server returned) 409\b/i.test(details) && remoteSources?.inputsChanged?.(item,inputs)) {
                // The source proxy rejected a stale format. No byte has entered
                // the program yet, so reacquire all inputs at the same offset.
                resolve(true);
              } else {
                if (item.source) {
                  reject(new AppError(remoteReadFailure(details)));
                  return;
                }
                const reason = details.replace(/(?:https?|rtmps?):\/\/[^\s'"]+/gi,'[URL]').trim();
                reject(new AppError('Não foi possível ler o vídeo ' + item.title + (reason ? '. ' + reason : '.')));
              }
            });
            child.stdout.pipe(sink, {end:false});
          });
          if (retrySelection) { retriedSelection = true; continue; }
        }
        retriedSelection = false;
        elapsed += duration;
        offset = 0;
        if (++index === media.length) {
          if (!playlist.loop) break;
          index = 0;
        }
      }
    } catch (error) {
      if (!cancelled) onError(error, index);
    } finally {
      if (!sink.destroyed && !sink.writableEnded) sink.end();
    }
  };
  const done = run().finally(() => {
    sink.removeListener('error', cancel);
    sink.removeListener('close', cancel);
  });
  return {cancel, done};
}

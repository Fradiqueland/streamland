"""Extract only pinned runtime files from a verified ZIP into a staging directory."""
from pathlib import Path, PurePosixPath
import hashlib, json, os, shutil, sys, tempfile, zipfile

def extract(archive, destination, members, expected):
    destination=Path(destination)
    records={item['name']:item for item in expected}
    if not isinstance(members,dict) or not members:
        raise ValueError('Runtime archive has no selected members')
    for member,name in members.items():
        parts=PurePosixPath(member).parts
        if (not parts or member.startswith('/') or '\\' in member or ':' in member or
            any(p in ('.','..') for p in parts) or name!=Path(name).name or name not in records):
            raise ValueError('Unsafe runtime archive member')
    destination.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='runtime-extract-',dir=destination.parent) as staging:
        staging=Path(staging)
        with zipfile.ZipFile(archive) as source:
            names=source.namelist()
            for member,name in members.items():
                if names.count(member)!=1:
                    raise ValueError('Missing or repeated runtime archive member')
                entry=source.getinfo(member);record=records[name]
                if entry.is_dir() or entry.file_size!=record['bytes'] or (entry.external_attr>>16)&0o170000==0o120000:
                    raise ValueError('Invalid runtime archive size or type')
                target=staging/name
                with source.open(entry) as incoming,target.open('xb') as outgoing:
                    shutil.copyfileobj(incoming,outgoing,length=1024*1024)
                with target.open('rb') as stream:
                    if hashlib.file_digest(stream,'sha256').hexdigest()!=record['sha256']:
                        raise ValueError('Runtime archive member checksum mismatch')
        for name in members.values():
            os.replace(staging/name,destination/name)

if __name__=='__main__':
    extract(sys.argv[1],sys.argv[2],json.loads(sys.argv[3]),json.loads(sys.argv[4]))

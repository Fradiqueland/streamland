"""Build and verify the universal Mac installer with the pinned portable package tool."""
from pathlib import Path
import argparse, hashlib, json, os, plistlib, re, shutil, subprocess, tempfile
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]
IDENTIFIER='net.antoniofradique.streamland.pkg'
APP_ID='net.gostreams.desktop'
EXECUTABLE_PATH=r'^\./Streamland\.app/Contents/(MacOS/Streamland|Resources/app/(runtime/darwin-(arm64|x64)/(node|ffmpeg|ffprobe)|vendor/yt-dlp/darwin/yt-dlp))$'

def digest(file):
    with Path(file).open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()

def run(args):
    result=subprocess.run([str(a) for a in args],capture_output=True,text=True)
    if result.returncode:raise RuntimeError(result.stdout+'\n'+result.stderr)
    return result.stdout

def build(tool,source,output,version):
    source=Path(source).resolve();output=Path(output).resolve()
    info=plistlib.loads((source/'Contents/Info.plist').read_bytes())
    if source.name!='Streamland.app' or info['CFBundleShortVersionString']!=version or info['CFBundleIdentifier']!=APP_ID:
        raise ValueError('Stale or unrelated Mac application')
    expected={}
    for p in source.rglob('*'):
        if p.is_symlink():raise ValueError('Unexpected installer symlink')
        if p.is_file():
            if any(part in ['data','.tmp','electron-session','node_modules'] for part in p.relative_to(source).parts):raise ValueError('Private state in installer')
            expected[p.relative_to(source).as_posix()]=digest(p)
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='mac-installer-',dir=output.parent) as scratch:
        work=Path(scratch);payload=work/'payload';payload.mkdir();shutil.copytree(source,payload/'Streamland.app',copy_function=shutil.copy2)
        component=work/'Streamland.pkg'
        windows_modes=['--executable',EXECUTABLE_PATH] if os.name=='nt' else []
        run([tool,'build',payload,component,'--identifier',IDENTIFIER,'--version',version,'--install-location','/Applications','--min-os-version','13.5.0','--no-bundle-relocation','--ownership','recommended','--exclude-xattr','.*',*windows_modes])
        distribution=work/'Distribution.xml'
        d=ET.Element('installer-gui-script',minSpecVersion='2');ET.SubElement(d,'title').text='Streamland '+version
        ET.SubElement(d,'options',customize='never',hostArchitectures='x86_64,arm64',**{'require-scripts':'false','allow-external-scripts':'no'})
        ET.SubElement(d,'domains',enable_localSystem='true',enable_anywhere='false',enable_currentUserHome='false')
        ET.SubElement(ET.SubElement(ET.SubElement(d,'volume-check'),'allowed-os-versions'),'os-version',min='13.5.0')
        ET.SubElement(d,'welcome',file='welcome.html');ET.SubElement(d,'conclusion',file='conclusion.html')
        ET.SubElement(ET.SubElement(d,'choices-outline'),'line',choice='streamland')
        ET.SubElement(ET.SubElement(d,'choice',id='streamland',visible='false'),'pkg-ref',id=IDENTIFIER)
        ET.SubElement(d,'pkg-ref',id=IDENTIFIER,version=version,onConclusion='none').text='#Streamland.pkg'
        close=ET.SubElement(ET.SubElement(d,'pkg-ref',id=IDENTIFIER),'must-close');ET.SubElement(close,'app',id=APP_ID)
        ET.SubElement(d,'product',id=APP_ID,version=version)
        ET.ElementTree(d).write(distribution,encoding='utf-8',xml_declaration=True)
        resources=work/'Resources';shutil.copytree(ROOT/'scripts/mac-installer-resources',resources)
        for p in resources.rglob('*.html'):p.write_text(p.read_text(encoding='utf-8').replace('1.5.1',version),encoding='utf-8')
        candidate=work/output.name
        run([tool,'product',candidate,'--distribution',distribution,'--package-path',work,'--resources',resources])
        extraction=work/'verified';run([tool,'extract',candidate,extraction])
        applications=list(extraction.rglob('Streamland.app'))
        if len(applications)!=1:raise ValueError('Unexpected installer application count')
        actual={p.relative_to(applications[0]).as_posix():digest(p) for p in applications[0].rglob('*') if p.is_file()}
        if actual!=expected:raise ValueError('Installer payload differs from verified application')
        entries=run([tool,'list',candidate,'--only-files','-o','json']).splitlines()
        modes={e['path']:int(e['mode'],8) for e in map(json.loads,entries)}
        for relative in expected:
            path='./Streamland.app/'+relative
            if re.fullmatch(EXECUTABLE_PATH,path):
                if modes.get(path)!=0o755:raise ValueError('Lost executable permission: '+relative)
                if os.name!='nt' and (applications[0]/relative).stat().st_mode&0o111==0:
                    raise ValueError('Extracted file is not executable: '+relative)
        run([tool,'info',candidate])
        candidate.replace(output)
    report={'version':version,'installer':str(output),'installerBytes':output.stat().st_size,'sha256':digest(output),'applicationFilesVerified':len(expected),'payloadBytesMatch':True,'architectures':['x64','arm64'],'minimumMacOS':'13.5.0','externalRuntimesRequired':False,'nativeInstallationVerified':False,'developerIDSigned':False,'notarized':False}
    output.with_suffix('.verification.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return report

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--tool',type=Path,required=True);parser.add_argument('--replace',action='store_true');args=parser.parse_args()
    version=json.loads((ROOT/'package.json').read_text())['version'];output=ROOT/'release'/f'Streamland-{version}-Mac-Universal.pkg'
    if output.exists() and not args.replace:raise FileExistsError('Existing installer preserved')
    print(json.dumps(build(args.tool.resolve(),ROOT/'release'/f'Streamland-{version}-mac/Streamland.app',output,version)),flush=True)

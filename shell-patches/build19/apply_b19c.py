# Build 19 native patch, part 3: the web view shrinks above the keyboard (native keyboard avoidance, like Cal AI's
# pinned Continue riding the keyboard) instead of WebKit scrolling the whole page up to reveal the field.
import os
root=os.path.expanduser('~/Desktop/Playbook/Playbook')
def edit(f,fn):
    p=os.path.join(root,f); s=open(p).read(); n=fn(s); assert n!=s, f; open(p,'w').write(n)
def f(s):
    old='''                // Full-bleed. The web app handles safe areas itself via CSS
                // env(safe-area-inset-*) (its <meta> uses viewport-fit=cover), so we
                // let it draw edge to edge rather than letterboxing it natively.
                .ignoresSafeArea()'''
    assert old in s
    s=s.replace(old,'''                // Full-bleed. The web app handles safe areas itself via CSS
                // env(safe-area-inset-*) (its <meta> uses viewport-fit=cover), so we
                // let it draw edge to edge rather than letterboxing it natively.
                // The keyboard region is NOT ignored (build 19): the web view shrinks above the keyboard, so a pinned
                // Continue button rides on top of it and WebKit never has to scroll/zoom the page to reveal a field.
                .ignoresSafeArea(.container)''')
    return s
edit('ContentView.swift',f)
def g(s):
    s=s.replace('''            let kb = keyboardHeight > 0 ? keyboardHeight : wv.bounds.height * 0.42
            lockPage = CGFloat(bottom) <= wv.bounds.height - kb - 12''','''            let full = wv.window?.bounds.height ?? wv.bounds.height
            let kb = keyboardHeight > 0 ? keyboardHeight : full * 0.42
            lockPage = CGFloat(bottom) <= full - kb - 12''')
    return s
edit('ContentView.swift',g)
print('ok')

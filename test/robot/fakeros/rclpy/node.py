class _Log:
    def __init__(self): self.lines=[]
    def info(self,m): self.lines.append(m)
    warn=info; error=info
class Node:
    def __init__(self,name): self._log=_Log()
    def get_logger(self): return self._log
    def create_publisher(self,t,topic,q):
        node=self
        class P:
            def publish(s,m): node.published.append((topic,m.data))
        if not hasattr(self,'published'): self.published=[]
        return P()
    def create_subscription(self,*a): pass

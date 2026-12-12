import os,sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
os.chdir(root);sys.path.insert(0,str(root))
# Protocol arguments are intentionally ignored, never interpreted as file paths or commands.
from reusable.game_publisher import main
main()

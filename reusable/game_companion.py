"""Compatibility entry point: launch the native publisher, never a web server."""
from .game_publisher import main
if __name__=='__main__':main()

"""Recover a persisted network lease without repeating any account operation."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_task_three import emit, request
from network_lifecycle import cleanup_network

if __name__ == '__main__':
    udid, cycle_id = sys.argv[1:3]
    passed = cleanup_network(udid, cycle_id, request, emit)
    emit({'type':'result','status':'passed' if passed else 'blocked','phase':'network-cleanup'})

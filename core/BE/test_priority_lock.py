import unittest
from concurrent.futures import ThreadPoolExecutor
from BE.priority_lock import PriorityLock


class PriorityLockTests(unittest.TestCase):
    def test_timed_out_waiter_is_removed_and_does_not_block_next_owner(self):
        lock = PriorityLock()
        self.assertTrue(lock.acquire())
        self.assertFalse(lock.acquire(priority=0, timeout=0.001))
        self.assertEqual(lock._waiters, [])
        lock.release()
        self.assertTrue(lock.acquire(timeout=0.01))
        lock.release()

    def test_interactive_ticks_pass_waiting_history_requests(self):
        lock = PriorityLock()
        order = []
        lock.acquire()

        def history():
            with lock:
                order.append("history")

        def user_tick():
            with lock.foreground():
                order.append("tick")

        with ThreadPoolExecutor(max_workers=2) as executor:
            background = executor.submit(history)
            foreground = executor.submit(user_tick)
            try:
                with lock._condition:
                    queued = lock._condition.wait_for(
                        lambda: len(lock._waiters) == 2, timeout=2
                    )
            finally:
                lock.release()
            background.result(timeout=2)
            foreground.result(timeout=2)
        self.assertTrue(queued)
        self.assertEqual(order, ["tick", "history"])

    def test_aging_prevents_background_starvation(self):
        lock = PriorityLock(max_fg_streak=2)
        lock.acquire(priority=0)
        order = []

        def bg():
            with lock.background():
                order.append("bg")

        def fg(label):
            with lock.foreground():
                order.append(label)

        with ThreadPoolExecutor(max_workers=4) as executor:
            f_bg = executor.submit(bg)
            with lock._condition:
                lock._condition.wait_for(lambda: len(lock._waiters) == 1, timeout=2)
            # Queue 3 foreground tasks while background is waiting
            f1 = executor.submit(fg, "fg1")
            f2 = executor.submit(fg, "fg2")
            f3 = executor.submit(fg, "fg3")
            with lock._condition:
                lock._condition.wait_for(lambda: len(lock._waiters) == 4, timeout=2)
            lock.release()
            for fut in (f_bg, f1, f2, f3):
                fut.result(timeout=2)
        # Background must run after at most max_fg_streak=2 foreground acquisitions
        self.assertLessEqual(order.index("bg"), 2)


if __name__ == "__main__":
    unittest.main()

from collections import defaultdict, deque


def descendants(tasks, root):
    children = defaultdict(list)
    for key, task in tasks.items():
        children[task.get("parent_id")].append(key)
    queue = deque(children[root])
    seen = {root}
    result = []
    while queue:
        key = queue.popleft()
        if key in seen:
            raise ValueError("Обнаружен цикл подзадач")
        seen.add(key)
        result.append(key)
        queue.extend(children[key])
    return result


def validate_tree(tasks):
    checked = set()
    for root in tasks:
        path = set()
        node = root
        while node is not None and node not in checked:
            if node in path or node not in tasks:
                raise ValueError("Недопустимая родительская задача")
            path.add(node)
            node = tasks[node].get("parent_id")
        checked.update(path)

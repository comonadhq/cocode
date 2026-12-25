struct CoCodeImageGalleryOrder: Equatable {
  private(set) var indices: [Int]
  private(set) var position: Int

  init(count: Int, selectedIndex: Int) {
    indices = Array(0..<count)
    position = selectedIndex
  }

  var current: Int { indices[position] }

  var near: [Int] {
    [position, position + 1, position - 1].filter(indices.indices.contains).map { indices[$0] }
  }

  mutating func move(to position: Int) {
    guard indices.indices.contains(position) else { return }
    self.position = position
  }

  mutating func remove(_ index: Int) {
    guard indices.count > 1, let removed = indices.firstIndex(of: index) else { return }
    indices.remove(at: removed)
    if removed < position || position == indices.count { position -= 1 }
  }
}

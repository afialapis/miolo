import TodoActions from "./TodoActions.jsx"
import TodoAdd from "./TodoAdd.jsx"
import TodoList from "./TodoList.jsx"

export default function TodosList() {
  return (
    <div className="flex flex-col-reverse md:flex-row gap-4 p-2 md:p-4">
      <div className="p-2 md:p-4 flex-1 min-w-0">
        <h1 className="text-3xl font-bold text-center mb-8 text-gray-800 dark:text-white">
          My Todo List
        </h1>

        {/* Add Todo Form */}
        <TodoAdd />

        {/* Todo List */}
        <TodoList />
      </div>

      <TodoActions />
    </div>
  )
}

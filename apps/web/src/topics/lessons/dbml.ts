import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A schema as text',
      text: 'DBML is a small language for writing down a database\'s tables, columns and links. You keep it in a .dbml file in Git. Tools turn that one file into a diagram and into SQL.',
      focus: ['Developer', 'schema.dbml (in Git)'],
    },
    {
      title: 'A table',
      text: 'A table is a name and its columns. Each column has a type, and settings in square brackets: pk, not null, unique, increment, default.',
      focus: ['schema.dbml (in Git)'],
      example: 'Table customers {\n  id integer [pk, increment]\n  email varchar(255) [not null, unique]\n}',
    },
    {
      title: 'Refs: four signs',
      text: '> is many-to-one, < is one-to-many, - is one-to-one and <> is many-to-many. The column that carries an inline ref is the foreign key.',
      example: 'customer_id integer [ref: > customers.id]',
      remember: 'The foreign key lives on the "many" side.',
    },
    {
      title: 'Indexes and enums',
      text: 'An indexes block lists indexes, including composite ones and composite primary keys. An enum is a fixed list of allowed values that a column can use as its type.',
      example: 'indexes {\n  (customer_id, created_at) [name: \'orders_by_customer\']\n}',
    },
    {
      title: 'The parser checks names',
      text: 'Before anything is drawn or exported, the parser checks that every ref points at a real table and column. A typo stops it, with the line and column.',
      focus: ['DBML Parser (@dbml/core)', 'Valid?'],
      example: "Table 'customer' does not exist in Schema 'public' (line 3, column 31)",
    },
    {
      title: 'One file, many outputs',
      text: 'The same file draws the diagram on dbdiagram.io, and dbml2sql writes SQL for PostgreSQL, MySQL, SQL Server or Oracle.',
      focus: ['ER Diagram (dbdiagram.io, Structura)', 'dbml2sql', 'SQL DDL (CREATE TABLE)'],
      example: 'dbml2sql schema.dbml --postgres -o schema.sql',
    },
    {
      title: 'Check what it writes',
      text: 'Types are copied as written, and settings a database lacks are dropped without a warning. A hash index vanishes on SQL Server. Run the SQL on a real database before you trust it.',
      focus: ['SQL DDL (CREATE TABLE)'],
      remember: 'Generated SQL is a draft, not a promise.',
    },
    {
      title: 'Not a migration tool',
      text: 'DBML describes the schema you want, not how to change a live one. Changes go through a migration tool. db2dbml can read a live database back into DBML.',
      focus: ['Migration Tool (Flyway, Prisma)', 'Database (PostgreSQL, MySQL…)', 'db2dbml / sql2dbml'],
    },
  ],
  quiz: [
    {
      question: 'Orders belong to one customer. Where does the ref go?',
      options: [
        'customers.id [ref: > orders.id]',
        'A list of order ids in customers',
        'orders.customer_id [ref: > customers.id]',
        'A many-to-many <> between them',
      ],
      answer: 2,
      why: 'The many side holds the foreign key: each order stores its customer\'s id, and > means many orders to one customer.',
    },
    {
      question: 'You export DBML with a hash index to SQL Server. What happens?',
      options: [
        'The export fails with an error',
        'The hash setting is dropped without a warning',
        'SQL Server builds a hash index',
        'DBML switches to MySQL',
      ],
      answer: 1,
      why: 'SQL Server has no hash index for normal tables, and the exporter quietly leaves the setting out. That is why you test generated SQL.',
    },
    {
      question: 'Why isn\'t DBML enough to change a live database?',
      options: [
        'It describes the target schema, not the ordered steps to reach it',
        'It can\'t describe foreign keys',
        'It only works with MySQL',
        'It deletes the data first',
      ],
      answer: 0,
      why: 'A live database needs recorded steps (add, fill, then constrain), and a rename must not become drop-and-create. Migration tools do that.',
    },
  ],
}

export default lesson

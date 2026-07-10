import "reflect-metadata";

const META_TABLE = Symbol("table");
const META_COLUMNS = Symbol("columns");
const META_PK = Symbol("primaryKey");
const META_FTS5 = Symbol("fts5");
const META_INDEX = Symbol("index");

/** 类装饰器目标（构造函数），替代不安全的 `Function` 类型 */
export type ClassCtor = { new (...args: any[]): object; readonly name: string };

export interface ColumnMeta {
  property: string;
  columnName: string;
  type: "INTEGER" | "TEXT" | "REAL";
  nullable: boolean;
}

export interface IndexMeta {
  /** 索引列（按顺序，支持复合索引），使用列名（与 @Column 的 columnName 一致） */
  columns: string[];
  /** 是否唯一索引 */
  unique: boolean;
  /** 自定义索引名；缺省自动生成 idx_{table}_{col1}_{col2}... */
  name?: string;
}

// 表名
export function Entity(tableName?: string) {
  return (ctor: ClassCtor) => {
    Reflect.defineMetadata(META_TABLE, tableName || ctor.name.toLowerCase(), ctor);
  };
}

// 主键
export function PrimaryKey(auto = false) {
  return (proto: any, prop: string) => {
    Reflect.defineMetadata(META_PK, { property: prop, auto }, proto.constructor);
  };
}

// 列名
export function Column(columnName?: string, type: "INTEGER" | "TEXT" | "REAL" = "TEXT", nullable = false) {
  return (proto: any, prop: string) => {
    const ctor = proto.constructor;
    const cols: ColumnMeta[] = Reflect.getMetadata(META_COLUMNS, ctor) || [];
    cols.push({
      property: prop,
      columnName: columnName || prop,
      type,
      nullable
    });
    Reflect.defineMetadata(META_COLUMNS, cols, ctor);
  };
}

/**
 * 用于标记 FTS5 字段和表名
 * @param config 虚拟表信息
 */
export function FTS5(config: FTS5Config) {
  return function (constructor: ClassCtor) {
    Reflect.defineMetadata(
      META_FTS5,
      {
        virtual_name: config.virtual_name,
        fields: config.fields,
        match_field: config.match_field,
        nested_match_field: config.nested_match_field
      },
      constructor
    );
  };
}

export interface FTS5Config {
  virtual_name: string;// 虚拟表名
  fields: string[];   // 虚拟表字段
  match_field: string;// 匹配字段
  nested_match_field?: string;// 内嵌分词字段
}

/**
 * 声明表索引（类装饰器，可在同一实体上重复使用以声明多个索引）。
 * 支持复合索引，列名需与 @Column 的 columnName 一致。
 *
 * @example
 * \@Index(["ownerId", "toId", "sequence"])
 * \@Index(["fromId", "toId"])
 * \@Entity("single_message")
 * class SingleMessage extends BaseEntity { ... }
 */
export function Index(columns: string[], options: { unique?: boolean; name?: string } = {}) {
  return (ctor: ClassCtor) => {
    const list: IndexMeta[] = Reflect.getMetadata(META_INDEX, ctor) || [];
    list.push({ columns, unique: options.unique ?? false, name: options.name });
    Reflect.defineMetadata(META_INDEX, list, ctor);
  };
}

// 导出 metadata keys
export const Metadata = {
  TABLE: META_TABLE,
  COLUMNS: META_COLUMNS,
  PRIMARY_KEY: META_PK,
  FTS5: META_FTS5,
  INDEX: META_INDEX
};
